import {
  GoogleGenAI,
  Type,
  type GenerateContentParameters,
  type GenerateContentResponse,
} from '@google/genai';
import type {
  DocReviewResult,
  MarkdownSourceType,
  PlannedSlide,
  PostVariant,
} from '../src/types';

export const DEFAULT_GEMINI_MODEL_CHAIN = [
  'gemini-4-hydrogen',
  'gemini-4-carbon',
  'gemini-4-argon',
  'gemini-3.8-flash',
  'gemini-3-flash-preview',
];

const GEMINI_TIMEOUT_MS = Math.max(1000, Number(process.env.GEMINI_TIMEOUT_MS) || 25_000);
const TOTAL_REQUEST_CAP_MS = 45_000;
const MAX_RETRIES_PER_MODEL = 2;
const BACKOFF_SCHEDULE_MS = [700, 1500];
const CIRCUIT_FAILURE_THRESHOLD = 2;
const CIRCUIT_COOLDOWN_MS = 90_000;

interface ModelCircuitState {
  consecutiveOverloads: number;
  coolingDownUntil: number;
}

export interface ModelHealthStatus {
  model: string;
  status: 'healthy' | 'cooling_down';
  secondsLeft: number;
  consecutiveOverloads: number;
}

const modelCircuits = new Map<string, ModelCircuitState>();

function getCircuitState(model: string): ModelCircuitState {
  let state = modelCircuits.get(model);
  if (!state) {
    state = { consecutiveOverloads: 0, coolingDownUntil: 0 };
    modelCircuits.set(model, state);
  }
  return state;
}

function parseModelChainFromEnv(): string[] {
  const raw = process.env.GEMINI_MODEL_CHAIN?.trim();
  const parsed = raw
    ? raw
        .split(',')
        .map((m) => m.trim().replace(/^models\//, ''))
        .filter(Boolean)
    : DEFAULT_GEMINI_MODEL_CHAIN;

  const deduped: string[] = [];
  for (const model of parsed) {
    if (!deduped.includes(model)) deduped.push(model);
  }
  return deduped.length > 0 ? deduped : [...DEFAULT_GEMINI_MODEL_CHAIN];
}

const configuredModelChain: string[] = parseModelChainFromEnv();
let activeModelChain: string[] = [...configuredModelChain];
let removedModelsOnStartup: string[] = [];
let startupValidated = false;

export class GeminiOverloadError extends Error {
  readonly statusCode = 503;
  constructor(message = 'Gemini is overloaded. Please try again in a few seconds.') {
    super(message);
    this.name = 'GeminiOverloadError';
  }
}

export class GeminiClientError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'GeminiClientError';
    this.statusCode = statusCode;
  }
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new GeminiClientError(
      500,
      'GEMINI_API_KEY is not configured. Add it in Settings > Secrets to run Gemini features.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function extractHttpStatus(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const anyErr = err as Record<string, unknown>;
  for (const key of ['status', 'statusCode', 'code']) {
    const val = anyErr[key];
    if (typeof val === 'number' && val >= 100 && val < 600) return val;
  }
  const resp = anyErr.response as Record<string, unknown> | undefined;
  if (resp && typeof resp.status === 'number') return resp.status;
  const msg = typeof anyErr.message === 'string' ? anyErr.message : '';
  const jsonCodeMatch = msg.match(/"code"\s*:\s*(\d{3})/);
  if (jsonCodeMatch) return Number(jsonCodeMatch[1]);
  const httpMatch = msg.match(/\b(400|401|403|404|429|500|502|503|504)\b/);
  if (httpMatch) return Number(httpMatch[1]);
  return undefined;
}

type ErrorDisposition =
  | { action: 'skip_model'; reason: string }
  | { action: 'abort'; status: number; message: string }
  | { action: 'retry'; reason: string };

function classifyGeminiError(err: unknown): ErrorDisposition {
  const status = extractHttpStatus(err);
  const rawMessage = err instanceof Error ? err.message : String(err);
  const lower = rawMessage.toLowerCase();

  // Model not found / unsupported -> skip this model immediately without retrying
  if (
    status === 404 ||
    lower.includes('not_found') ||
    lower.includes('is not found') ||
    lower.includes('model not found') ||
    lower.includes('is not supported') ||
    lower.includes('not supported for generatecontent') ||
    lower.includes('unsupported model') ||
    lower.includes('unknown model')
  ) {
    return { action: 'skip_model', reason: 'Model not found or unsupported' };
  }

  // Non-retryable 400 / 401 / 403 client/auth errors
  if (status === 401 || status === 403 || lower.includes('permission_denied') || lower.includes('unauthenticated')) {
    return {
      action: 'abort',
      status: status || 403,
      message: 'Gemini API authentication or permission failed. Check Settings > Secrets.',
    };
  }
  if (status === 400 || lower.includes('api_key_invalid') || lower.includes('invalid_argument')) {
    return {
      action: 'abort',
      status: 400,
      message: lower.includes('api_key')
        ? 'Gemini API key is invalid. Check Settings > Secrets.'
        : 'The request could not be processed by Gemini. Try shortening or adjusting the input.',
    };
  }

  // Retryable 503, 429, 5xx, network, and timeout errors
  if (
    status === 503 ||
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 504 ||
    lower.includes('unavailable') ||
    lower.includes('overloaded') ||
    lower.includes('resource_exhausted') ||
    lower.includes('rate limit') ||
    lower.includes('quota') ||
    lower.includes('timed out') ||
    lower.includes('timeout') ||
    lower.includes('etimedout') ||
    lower.includes('econnreset') ||
    lower.includes('econnrefused') ||
    lower.includes('enotfound') ||
    lower.includes('fetch failed') ||
    lower.includes('network')
  ) {
    return { action: 'retry', reason: status ? `HTTP ${status}` : 'Network/timeout error' };
  }

  return { action: 'retry', reason: 'Transient error' };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runAttemptWithTimeout<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  label: string
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      fn(controller.signal),
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function validateModelChainOnStartup(): Promise<void> {
  startupValidated = true;
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    console.warn('[Gemini] Startup validation skipped: GEMINI_API_KEY is not set.');
    return;
  }

  try {
    const ai = getGeminiClient();
    const availableNames = new Set<string>();

    await runAttemptWithTimeout(
      async () => {
        const pager = await ai.models.list();
        for await (const m of pager) {
          if (typeof m.name === 'string') {
            availableNames.add(m.name.replace(/^models\//, ''));
          }
          const anyModel = m as unknown as Record<string, unknown>;
          if (typeof anyModel.baseModelId === 'string') {
            availableNames.add(anyModel.baseModelId.replace(/^models\//, ''));
          }
        }
      },
      8000,
      'Model list validation'
    );

    if (availableNames.size === 0) {
      console.warn('[Gemini] Startup model list returned empty; keeping configured GEMINI_MODEL_CHAIN.');
      return;
    }

    const filtered: string[] = [];
    const removed: string[] = [];
    for (const model of configuredModelChain) {
      if (availableNames.has(model)) {
        filtered.push(model);
      } else {
        removed.push(model);
      }
    }

    if (removed.length > 0) {
      console.warn(
        `[Gemini] Startup validation removed unavailable models from GEMINI_MODEL_CHAIN: ${removed.join(', ')}`
      );
    }

    if (filtered.length > 0) {
      activeModelChain = filtered;
      removedModelsOnStartup = removed;
    } else {
      console.warn(
        '[Gemini] None of the configured GEMINI_MODEL_CHAIN entries matched client.models.list(); keeping configured chain unchanged.'
      );
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[Gemini] Startup client.models.list() failed (${msg}); keeping configured chain unchanged.`);
  }
}

export function getModelChainInfo(): {
  activeChain: string[];
  configuredChain: string[];
  removedModels: string[];
  validated: boolean;
  models: ModelHealthStatus[];
} {
  const now = Date.now();
  const models: ModelHealthStatus[] = activeModelChain.map((model) => {
    const state = getCircuitState(model);
    const secondsLeft =
      state.coolingDownUntil > now ? Math.ceil((state.coolingDownUntil - now) / 1000) : 0;
    return {
      model,
      status: secondsLeft > 0 ? 'cooling_down' : 'healthy',
      secondsLeft,
      consecutiveOverloads: state.consecutiveOverloads,
    };
  });

  return {
    activeChain: [...activeModelChain],
    configuredChain: [...configuredModelChain],
    removedModels: [...removedModelsOnStartup],
    validated: startupValidated,
    models,
  };
}

export function getSafeGeminiErrorResponse(err: unknown): { status: number; error: string } {
  if (err instanceof GeminiOverloadError) {
    return { status: 503, error: 'Gemini is overloaded. Please try again in a few seconds.' };
  }
  if (err instanceof GeminiClientError) {
    return { status: err.statusCode, error: err.message };
  }
  const msg = err instanceof Error ? err.message : '';
  // Never expose raw provider JSON or upstream stack payloads
  if (
    !msg ||
    msg.trim().startsWith('{') ||
    msg.includes('"error"') ||
    /\b(503|429|resource_exhausted|unavailable|overloaded|timed out)\b/i.test(msg)
  ) {
    return { status: 503, error: 'Gemini is overloaded. Please try again in a few seconds.' };
  }
  return { status: 500, error: 'Gemini is overloaded. Please try again in a few seconds.' };
}

function isOverload503Or429(err: unknown): boolean {
  const status = extractHttpStatus(err);
  if (status === 503 || status === 429) return true;
  const rawMessage = err instanceof Error ? err.message : String(err);
  const lower = rawMessage.toLowerCase();
  return (
    lower.includes('unavailable') ||
    lower.includes('overloaded') ||
    lower.includes('resource_exhausted') ||
    lower.includes('rate limit')
  );
}

function findNextAvailableModel(models: string[], currentIndex: number, now: number): string | undefined {
  for (let i = currentIndex + 1; i < models.length; i++) {
    const candidate = models[i];
    const candidateState = getCircuitState(candidate);
    if (candidateState.coolingDownUntil <= now) {
      return candidate;
    }
  }
  return models[currentIndex + 1];
}

export async function callGeminiWithRetry(params: {
  contents: GenerateContentParameters['contents'];
  config?: GenerateContentParameters['config'];
  label?: string;
}): Promise<{ result: GenerateContentResponse; modelUsed: string }> {
  const ai = getGeminiClient();
  const label = params.label || 'Gemini request';
  const deadline = Date.now() + TOTAL_REQUEST_CAP_MS;
  const models = activeModelChain.length > 0 ? activeModelChain : configuredModelChain;

  for (let mIdx = 0; mIdx < models.length; mIdx++) {
    const model = models[mIdx];
    const circuit = getCircuitState(model);
    const now = Date.now();

    if (circuit.coolingDownUntil > now) {
      const secsLeft = Math.ceil((circuit.coolingDownUntil - now) / 1000);
      const nextModel = findNextAvailableModel(models, mIdx, now);
      if (nextModel) {
        console.warn(`[Gemini] ${model} cooling down (${secsLeft}s left), using ${nextModel}`);
      } else {
        console.warn(`[Gemini] ${model} cooling down (${secsLeft}s left), skipping`);
      }
      continue;
    }

    // If cooldown has elapsed, allow a single probe attempt; if it succeeds, mark healthy
    const isCooldownProbe = circuit.coolingDownUntil > 0 && circuit.coolingDownUntil <= now;
    const maxRetriesForModel = isCooldownProbe ? 0 : MAX_RETRIES_PER_MODEL;

    for (let retryIdx = 0; retryIdx <= maxRetriesForModel; retryIdx++) {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 300) {
        console.error(`[Gemini] ${label} hit 45s hard request cap before trying ${model}`);
        throw new GeminiOverloadError();
      }

      const attemptTimeoutMs = Math.min(GEMINI_TIMEOUT_MS, remainingMs);

      try {
        const result = await runAttemptWithTimeout(
          (signal) =>
            ai.models.generateContent({
              model,
              contents: params.contents,
              config: {
                ...(params.config || {}),
                abortSignal: signal,
              },
            }),
          attemptTimeoutMs,
          `${label} (${model})`
        );

        circuit.consecutiveOverloads = 0;
        circuit.coolingDownUntil = 0;
        if (isCooldownProbe) {
          console.log(`[Gemini] ${model} recovered after cooldown and is healthy`);
        }
        console.log(`[Gemini] ${label} succeeded with model: ${model}`);
        return { result, modelUsed: model };
      } catch (err) {
        const disposition = classifyGeminiError(err);

        if (disposition.action === 'abort') {
          circuit.consecutiveOverloads = 0;
          console.error(`[Gemini] ${label} aborted on ${model} (${disposition.status}): ${disposition.message}`);
          throw new GeminiClientError(disposition.status, disposition.message);
        }

        if (disposition.action === 'skip_model') {
          console.warn(`[Gemini] ${label} skipping model ${model}: ${disposition.reason}`);
          break;
        }

        const errNow = Date.now();
        const overload = isOverload503Or429(err);

        if (isCooldownProbe) {
          if (overload) {
            circuit.consecutiveOverloads = CIRCUIT_FAILURE_THRESHOLD;
            circuit.coolingDownUntil = errNow + CIRCUIT_COOLDOWN_MS;
          } else {
            circuit.consecutiveOverloads = 0;
            circuit.coolingDownUntil = 0;
          }
          const nextModel = findNextAvailableModel(models, mIdx, errNow);
          if (overload && nextModel) {
            console.warn(`[Gemini] ${model} cooling down for 90s, using ${nextModel}`);
          } else {
            console.warn(
              `[Gemini] ${label} cooldown probe failed on ${model} (${disposition.reason}); moving to next model`
            );
          }
          break;
        }

        if (overload) {
          circuit.consecutiveOverloads += 1;
          if (circuit.consecutiveOverloads >= CIRCUIT_FAILURE_THRESHOLD) {
            circuit.coolingDownUntil = errNow + CIRCUIT_COOLDOWN_MS;
            const nextModel = findNextAvailableModel(models, mIdx, errNow);
            if (nextModel) {
              console.warn(`[Gemini] ${model} cooling down for 90s, using ${nextModel}`);
            } else {
              console.warn(`[Gemini] ${model} cooling down for 90s; no backup models available`);
            }
            break;
          }
        } else {
          circuit.consecutiveOverloads = 0;
        }

        // Shorter backoff (~700ms, then ~1.5s plus jitter)
        if (retryIdx < maxRetriesForModel) {
          const baseBackoffMs = BACKOFF_SCHEDULE_MS[retryIdx] ?? 1500;
          const jitterMs = Math.floor(Math.random() * 200);
          const remainingAfterErr = deadline - Date.now();
          const sleepMs = Math.min(baseBackoffMs + jitterMs, remainingAfterErr - 600);

          if (sleepMs <= 150) {
            console.warn(`[Gemini] ${label} out of 45s budget while retrying ${model}`);
            throw new GeminiOverloadError();
          }

          console.warn(
            `[Gemini] ${label} hit ${disposition.reason} on ${model}; retry ${retryIdx + 1}/${maxRetriesForModel} in ${sleepMs}ms`
          );
          await sleep(sleepMs);
        } else {
          const nextModel = findNextAvailableModel(models, mIdx, errNow);
          console.warn(
            `[Gemini] ${label} exhausted ${maxRetriesForModel} retries on ${model}${nextModel ? `; using ${nextModel}` : ''}`
          );
        }
      }
    }
  }

  throw new GeminiOverloadError();
}

// 1. AI SLIDE PLANNER
export async function planSlidesFromMarkdown(params: {
  markdown: string;
  docTitle: string;
  shareUrl?: string;
}): Promise<{ slides: PlannedSlide[]; modelUsed: string }> {
  const truncatedMd = params.markdown.slice(0, 18000);
  const ctaLink = params.shareUrl || 'https://linkbud.app/v/your-doc';

  const prompt = [
    `Document Title: ${params.docTitle || 'Untitled Markdown Document'}`,
    `Share Link for final slide CTA: ${ctaLink}`,
    '',
    'Markdown Source:',
    '```markdown',
    truncatedMd,
    '```',
  ].join('\n');

  const { result: response, modelUsed } = await callGeminiWithRetry({
    label: 'Slide planner',
    contents: prompt,
    config: {
      systemInstruction: [
        'Convert the Markdown document into a structured LinkedIn 4:5 Carousel slide plan of 6 to 10 slides.',
        'Slide 1 must have kind="hook" as an engaging title/hook slide.',
        'The final slide must have kind="cta" with a call-to-action containing the provided Share Link.',
        'For middle slides, use kind="bullets", kind="code", or kind="table".',
        'CRITICAL: Whenever you include a code block or markdown table in codeOrTable, copy it EXACTLY verbatim from the source Markdown without rewriting or altering syntax.',
        'Keep bullets to 1-3 short, punchy items per slide (max ~16 words each).',
        'Include a concise single-line speakerHook on every slide.',
      ].join(' '),
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          slides: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                slideNumber: { type: Type.INTEGER },
                kind: {
                  type: Type.STRING,
                  description: 'One of: hook, bullets, code, table, cta',
                },
                title: { type: Type.STRING },
                bullets: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
                codeOrTable: {
                  type: Type.STRING,
                  description: 'Exact verbatim code block or markdown table from the source, or empty string.',
                },
                speakerHook: {
                  type: Type.STRING,
                  description: 'One concise takeaway or transition hook for this slide.',
                },
              },
              required: ['slideNumber', 'kind', 'title', 'bullets', 'speakerHook'],
            },
          },
        },
        required: ['slides'],
      },
    },
  });

  const rawText = response.text?.trim();
  if (!rawText) {
    throw new GeminiOverloadError();
  }

  const parsed = JSON.parse(rawText) as { slides: PlannedSlide[] };
  if (!Array.isArray(parsed.slides) || parsed.slides.length === 0) {
    throw new GeminiOverloadError();
  }

  const slides = parsed.slides.slice(0, 12).map((s, idx) => ({
    slideNumber: idx + 1,
    kind: ['hook', 'bullets', 'code', 'table', 'cta'].includes(s.kind) ? s.kind : 'bullets',
    title: s.title || `Slide ${idx + 1}`,
    bullets: Array.isArray(s.bullets) ? s.bullets.slice(0, 4) : [],
    codeOrTable: s.codeOrTable?.trim() || undefined,
    speakerHook: s.speakerHook || '',
  }));

  return { slides, modelUsed };
}

// 2. OG IMAGE KEYWORDS + PALETTE EXTRACTION
export async function extractOgKeywords(params: {
  docTitle: string;
  markdown: string;
}): Promise<{ keywords: string[]; accentColor: string; modelUsed: string }> {
  const prompt = `Title: ${params.docTitle}\n\nExcerpt:\n${params.markdown.slice(0, 5000)}`;

  const { result: response, modelUsed } = await callGeminiWithRetry({
    label: 'OG metadata extraction',
    contents: prompt,
    config: {
      systemInstruction:
        'Extract exactly 3 crisp 1-2 word technical topic keywords from the document, plus one dark high-contrast accent hex color suitable for an editorial cover.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          keywords: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Exactly 3 short topic keywords.',
          },
          accentColor: {
            type: Type.STRING,
            description: 'Hex color like #0A66C2, #0F766E, #1D4ED8, or #334155.',
          },
        },
        required: ['keywords', 'accentColor'],
      },
    },
  });

  const rawText = response.text?.trim();
  if (!rawText) {
    throw new GeminiOverloadError();
  }

  const parsed = JSON.parse(rawText) as { keywords: string[]; accentColor: string };
  const keywords = (parsed.keywords || []).slice(0, 3).map((k) => k.trim()).filter(Boolean);
  const safeHex = /^#[0-9a-fA-F]{6}$/.test(parsed.accentColor || '') ? parsed.accentColor : '#0A66C2';
  return {
    keywords: keywords.length > 0 ? keywords : ['Engineering', 'Markdown', 'Architecture'],
    accentColor: safeHex,
    modelUsed,
  };
}

// 3. LINKEDIN POST WRITER WITH 3 VARIANTS + FEEDBACK REVISION
const POST_WORD_LIMITS: Record<PostVariant['style'], number> = {
  Concise: 80,
  Technical: 180,
  Storytelling: 200,
};

function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function truncateToWords(text: string, maxWords: number): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return text.trim();
  return words.slice(0, maxWords).join(' ');
}

function normalizeParagraphs(raw: string, shareUrl: string): string[] {
  const stripped = raw
    .replaceAll(shareUrl, '')
    .replace(/\{\{SHARE_LINK\}\}/g, '')
    .replace(/#\w+/g, '')
    // Break any inline "1. ... 2. ... 3. ..." into separate lines
    .replace(/\s+(\d+\.)\s+/g, '\n• ')
    .replace(/\r\n/g, '\n');

  return stripped
    .split(/\n{2,}/)
    .map((p) =>
      p
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          if (/^(\d+\.|[-*])\s+/.test(line)) {
            return `• ${line.replace(/^(\d+\.|[-*])\s+/, '').trim()}`;
          }
          return line;
        })
        .join('\n')
    )
    .filter(Boolean);
}

function formatAndLimitVariant(
  raw: Omit<PostVariant, 'unicodePost'>,
  style: PostVariant['style'],
  shareUrl: string
): Omit<PostVariant, 'unicodePost'> {
  const maxWords = POST_WORD_LIMITS[style];
  const hookWords = (raw.hook || '').replace(/\s+/g, ' ').trim().split(/\s+/).filter(Boolean);
  const hook = hookWords.slice(0, 12).join(' ') || 'Key engineering takeaways from this guide.';

  const cleanHashtags = (raw.hashtags || [])
    .map((t) => t.replace(/^#/, '').replace(/[^a-zA-Z0-9_]/g, '').trim())
    .filter(Boolean)
    .slice(0, style === 'Concise' ? 3 : 4);
  const hashtagsLine =
    cleanHashtags.length > 0
      ? cleanHashtags.map((t) => `#${t}`).join(' ')
      : '#Engineering #Markdown';

  const cleanBullets = (raw.takeaways || [])
    .map((b) =>
      b
        .replace(/\r?\n/g, ' ')
        .replace(/^(\d+\.|[-*•→])\s*/, '')
        .trim()
    )
    .filter(Boolean)
    .slice(0, style === 'Concise' ? 3 : 4);

  const bulletPrefix = style === 'Technical' ? '→' : '•';
  let bullets = cleanBullets.map((b) => `${bulletPrefix} ${b}`);

  // For Concise: 1 hook + 3 short bullet lines + link + hashtags (no extra body paragraphs)
  let paragraphs = style === 'Concise' ? [] : normalizeParagraphs(raw.body || '', shareUrl);
  // Avoid duplicating hook inside first paragraph
  if (paragraphs.length > 0 && paragraphs[0].toLowerCase().startsWith(hook.toLowerCase())) {
    paragraphs = paragraphs.slice(1);
  }

  const assemble = (paras: string[], buls: string[]): string => {
    const sections: string[] = [hook];
    if (paras.length > 0) sections.push(paras.join('\n\n'));
    if (buls.length > 0) sections.push(buls.join('\n'));
    sections.push(shareUrl);
    sections.push(hashtagsLine);
    return sections.join('\n\n');
  };

  let fullPost = assemble(paragraphs, bullets);

  // Enforce strict word limits server-side by trimming body then bullets (never dropping hook, link, or hashtags)
  if (countWords(fullPost) > maxWords) {
    const fixedWords = countWords([hook, shareUrl, hashtagsLine].join(' '));
    let remaining = Math.max(10, maxWords - fixedWords);

    if (style === 'Concise') {
      const perBullet = Math.max(4, Math.floor(remaining / Math.max(1, bullets.length)) - 1);
      bullets = bullets.map((b) => `${bulletPrefix} ${truncateToWords(b.replace(/^[•→]\s*/, ''), perBullet)}`);
      fullPost = assemble([], bullets);
    } else {
      const bulletBudget = Math.min(
        countWords(bullets.join(' ')),
        Math.floor(remaining * 0.4)
      );
      const trimmedBullets: string[] = [];
      let usedBulletWords = 0;
      for (const b of bullets) {
        const w = countWords(b);
        if (usedBulletWords + w <= bulletBudget) {
          trimmedBullets.push(b);
          usedBulletWords += w;
        } else {
          const left = bulletBudget - usedBulletWords;
          if (left >= 5) {
            trimmedBullets.push(`${bulletPrefix} ${truncateToWords(b.replace(/^[•→]\s*/, ''), left - 1)}`);
            usedBulletWords += left;
          }
          break;
        }
      }
      bullets = trimmedBullets;
      const bodyBudget = Math.max(0, remaining - usedBulletWords);
      const trimmedParas: string[] = [];
      let usedBodyWords = 0;
      for (const p of paragraphs) {
        const w = countWords(p);
        if (usedBodyWords + w <= bodyBudget) {
          trimmedParas.push(p);
          usedBodyWords += w;
        } else {
          const left = bodyBudget - usedBodyWords;
          if (left >= 6) {
            trimmedParas.push(`${truncateToWords(p, left - 1)}...`);
          }
          break;
        }
      }
      paragraphs = trimmedParas;
      fullPost = assemble(paragraphs, bullets);
    }

    // Final safety cap in case of edge cases
    while (countWords(fullPost) > maxWords && paragraphs.length > 0) {
      paragraphs.pop();
      fullPost = assemble(paragraphs, bullets);
    }
    while (countWords(fullPost) > maxWords && bullets.length > 1) {
      bullets.pop();
      fullPost = assemble(paragraphs, bullets);
    }
    if (countWords(fullPost) > maxWords && bullets.length === 1) {
      const fixed = countWords([hook, shareUrl, hashtagsLine].join(' '));
      const allow = Math.max(3, maxWords - fixed - 1);
      bullets = [`${bulletPrefix} ${truncateToWords(bullets[0].replace(/^[•→]\s*/, ''), allow)}`];
      fullPost = assemble(paragraphs, bullets);
    }
  }

  return {
    style,
    hook,
    body: paragraphs.join('\n\n'),
    takeaways: bullets.map((b) => b.replace(/^[•→]\s*/, '')),
    hashtags: cleanHashtags,
    fullPost,
  };
}

export async function generateLinkedInPostVariants(params: {
  markdown: string;
  title: string;
  sourceType: MarkdownSourceType;
  sourceLabel: string;
  shareUrl: string;
  audience: string;
}): Promise<{ variants: Omit<PostVariant, 'unicodePost'>[]; modelUsed: string }> {
  const truncatedMd = params.markdown.slice(0, 18000);
  const shareTokenOrUrl = params.shareUrl || '{{SHARE_LINK}}';

  const prompt = [
    `Document Title: ${params.title}`,
    `Source: ${params.sourceType} (${params.sourceLabel})`,
    `Target Audience: ${params.audience || 'Software engineers and technical builders'}`,
    `Share Link / Token to place on its own line in EVERY variant: ${shareTokenOrUrl}`,
    '',
    'Markdown Content:',
    '```markdown',
    truncatedMd,
    '```',
  ].join('\n');

  const { result: response, modelUsed } = await callGeminiWithRetry({
    label: 'LinkedIn post generation',
    contents: prompt,
    config: {
      systemInstruction: [
        'Generate 3 distinct LinkedIn post variants in one response: Technical, Storytelling, and Concise.',
        'Write strictly about what the document teaches the reader. Do NOT mention internal implementation details (such as SSRF, rate limits, Express, jsPDF, Gemini, or library names) unless the document itself is explicitly about them.',
        'Formatting rules for EVERY variant:',
        '1. hook: A single opening line of AT MOST 12 words.',
        '2. body: Short paragraphs separated by blank lines (\\n\\n). For Concise, keep body empty so Concise contains only the hook + 3 short bullet lines + link + hashtags.',
        '3. takeaways: 3 short bullet strings (one idea per bullet; never use inline "1. 2. 3." in a single paragraph).',
        '4. hashtags: 3 to 4 crisp hashtags (without #).',
        `5. fullPost: Separate every section with a blank line (\\n\\n): first line hook, then short body paragraphs (if any), then bullet lines starting with "• " or "→ " one per line, then the exact link/token (${shareTokenOrUrl}) on its own line, then hashtags on the last line separated by a blank line.`,
        'Strict total word limits across fullPost: Concise <= 80 words total; Technical <= 180 words total; Storytelling <= 200 words total.',
        'Avoid generic AI filler ("delve", "game-changer", "revolutionize", "tapestry"). Use crisp, credible prose.',
      ].join(' '),
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          variants: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                style: {
                  type: Type.STRING,
                  description: 'Exactly one of: Technical, Storytelling, Concise',
                },
                hook: { type: Type.STRING },
                body: { type: Type.STRING },
                takeaways: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
                hashtags: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
                fullPost: { type: Type.STRING },
              },
              required: ['style', 'hook', 'body', 'takeaways', 'hashtags', 'fullPost'],
            },
          },
        },
        required: ['variants'],
      },
    },
  });

  const rawText = response.text?.trim();
  if (!rawText) {
    throw new GeminiOverloadError();
  }

  const parsed = JSON.parse(rawText) as { variants: Omit<PostVariant, 'unicodePost'>[] };
  const styles: Array<PostVariant['style']> = ['Technical', 'Storytelling', 'Concise'];

  const variants = styles.map((expectedStyle, idx) => {
    const matched =
      (parsed.variants || []).find((v) => v.style === expectedStyle) ||
      (parsed.variants || [])[idx] || {
        style: expectedStyle,
        hook: params.title,
        body: '',
        takeaways: [],
        hashtags: ['Engineering', 'Markdown'],
        fullPost: '',
      };
    return formatAndLimitVariant(matched, expectedStyle, shareTokenOrUrl);
  });

  return { variants, modelUsed };
}

export async function revisePostVariant(params: {
  variant: Omit<PostVariant, 'unicodePost'>;
  feedback: string;
  markdown: string;
  shareUrl: string;
}): Promise<{ variant: Omit<PostVariant, 'unicodePost'>; modelUsed: string }> {
  const shareTokenOrUrl = params.shareUrl || '{{SHARE_LINK}}';
  const maxWords = POST_WORD_LIMITS[params.variant.style] || 180;

  const prompt = [
    `Original Style: ${params.variant.style} (strict max ${maxWords} words total)`,
    `Current Draft:\n${params.variant.fullPost}`,
    `User Feedback: ${params.feedback}`,
    `Share Link / Token (must stay on its own line): ${shareTokenOrUrl}`,
    '',
    'Source Markdown Excerpt:',
    params.markdown.slice(0, 8000),
  ].join('\n\n');

  const { result: response, modelUsed } = await callGeminiWithRetry({
    label: 'Post revision',
    contents: prompt,
    config: {
      systemInstruction: [
        'Revise the LinkedIn post draft strictly following the user feedback while keeping facts accurate to what the document teaches.',
        'Do NOT mention internal app implementation details (SSRF, rate limits, library names) unless the document itself covers them.',
        `Keep hook <= 12 words, short paragraphs separated by blank lines (\\n\\n), one bullet per line (never inline 1. 2. 3.), the link/token on its own line, hashtags on the last line after a blank line, and total words <= ${maxWords}.`,
      ].join(' '),
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          style: { type: Type.STRING },
          hook: { type: Type.STRING },
          body: { type: Type.STRING },
          takeaways: { type: Type.ARRAY, items: { type: Type.STRING } },
          hashtags: { type: Type.ARRAY, items: { type: Type.STRING } },
          fullPost: { type: Type.STRING },
        },
        required: ['style', 'hook', 'body', 'takeaways', 'hashtags', 'fullPost'],
      },
    },
  });

  const rawText = response.text?.trim();
  if (!rawText) {
    throw new GeminiOverloadError();
  }

  const revised = JSON.parse(rawText) as Omit<PostVariant, 'unicodePost'>;
  return {
    variant: formatAndLimitVariant(revised, params.variant.style, shareTokenOrUrl),
    modelUsed,
  };
}

// 4. "EXPLAIN THIS DOC" READER ASSISTANT
export async function generateDocSuggestedQuestions(params: {
  docTitle: string;
  markdown: string;
}): Promise<{ questions: string[]; modelUsed: string }> {
  const { result: response, modelUsed } = await callGeminiWithRetry({
    label: 'Suggested questions',
    contents: `Title: ${params.docTitle}\n\nDocument:\n${params.markdown.slice(0, 12000)}`,
    config: {
      systemInstruction:
        'Generate exactly 3 concise, practical reader questions that can be answered directly from this Markdown document.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          questions: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
        },
        required: ['questions'],
      },
    },
  });

  const rawText = response.text?.trim();
  if (!rawText) {
    throw new GeminiOverloadError();
  }
  const parsed = JSON.parse(rawText) as { questions: string[] };
  return {
    questions: (parsed.questions || []).slice(0, 3),
    modelUsed,
  };
}

export async function answerDocQuestion(params: {
  docTitle: string;
  markdown: string;
  question: string;
}): Promise<{ answer: string; modelUsed: string }> {
  const cappedMarkdown = params.markdown.slice(0, 16000);
  const cappedQuestion = params.question.slice(0, 500);

  const { result: response, modelUsed } = await callGeminiWithRetry({
    label: 'Document Q&A',
    contents: [
      `Document Title: ${params.docTitle}`,
      'Document Content:',
      '```markdown',
      cappedMarkdown,
      '```',
      '',
      `Reader Question: ${cappedQuestion}`,
    ].join('\n'),
    config: {
      systemInstruction:
        'Answer ONLY from the provided document. If the answer is not in the document, say so explicitly and do not invent details. Keep answers clear and concise.',
    },
  });

  const answer = response.text?.trim();
  if (!answer) {
    throw new GeminiOverloadError();
  }
  return { answer, modelUsed };
}

// 5. DOC QUALITY CHECK BEFORE PUBLISH
export async function reviewMarkdownQuality(params: {
  docTitle: string;
  markdown: string;
}): Promise<DocReviewResult & { modelUsed: string }> {
  const cappedMarkdown = params.markdown.slice(0, 18000);

  const { result: response, modelUsed } = await callGeminiWithRetry({
    label: 'Document quality review',
    contents: [
      `Current Title Field: ${params.docTitle || '(empty)'}`,
      '',
      'Markdown Content:',
      '```markdown',
      cappedMarkdown,
      '```',
    ].join('\n'),
    config: {
      systemInstruction: [
        'Review this Markdown document before LinkedIn publishing.',
        'Check strictly for: (1) broken/relative/placeholder links, (2) missing H1 title or empty docTitle, (3) oversized code blocks (>18 lines) that will clip on a 4:5 LinkedIn PDF slide, and (4) an unclear or overly buried opening paragraph.',
        'Return a concise checklist of concrete issues. If everything looks good, set status="ready" and return an empty issues array.',
        'Set canAutoFix=true ONLY when you provide a safe deterministic fix: either fixedTitle (for missing title) or exact targetSnippet + replacementSnippet (for fixing an unclear opening paragraph or placeholder link). Never set canAutoFix=true for code block splitting.',
      ].join(' '),
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          status: {
            type: Type.STRING,
            description: 'Either "ready" or "needs_attention"',
          },
          summary: { type: Type.STRING },
          issues: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                id: { type: Type.STRING },
                severity: { type: Type.STRING, description: 'warning or suggestion' },
                category: {
                  type: Type.STRING,
                  description: 'links, title, code_block, or opening',
                },
                message: { type: Type.STRING },
                canAutoFix: { type: Type.BOOLEAN },
                fixLabel: { type: Type.STRING },
                fixedTitle: { type: Type.STRING },
                targetSnippet: { type: Type.STRING },
                replacementSnippet: { type: Type.STRING },
              },
              required: ['id', 'severity', 'category', 'message', 'canAutoFix'],
            },
          },
        },
        required: ['status', 'summary', 'issues'],
      },
    },
  });

  const rawText = response.text?.trim();
  if (!rawText) {
    throw new GeminiOverloadError();
  }

  const parsed = JSON.parse(rawText) as DocReviewResult;
  return {
    status: parsed.status === 'ready' ? 'ready' : 'needs_attention',
    summary: parsed.summary || 'Review complete.',
    issues: Array.isArray(parsed.issues) ? parsed.issues.slice(0, 8) : [],
    modelUsed,
  };
}
