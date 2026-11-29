import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import type { MarkdownDocPost, MarkdownSourceType } from './src/types';
import {
  answerDocQuestion,
  generateDocSuggestedQuestions,
  generateLinkedInPostVariants,
  getModelChainInfo,
  getSafeGeminiErrorResponse,
  planSlidesFromMarkdown,
  reviewMarkdownQuality,
  revisePostVariant,
  validateModelChainOnStartup,
} from './server/geminiService';
import { extractMarkdownMetadata, fetchExternalMarkdown } from './server/markdownFetcher';
import { generateAndSaveOgCover, getExistingOgImagePath } from './server/ogImageService';
import {
  addPost,
  createSlug,
  CURRENT_USER,
  deletePost,
  escapeHtml,
  exportStoreJson,
  getPersistenceStatus,
  getPostBySlug,
  importStorePosts,
  listPosts,
  updatePostMeta,
} from './server/store';
import { markdownToLinkedInUnicode } from './src/utils/linkedinFormatter';

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
const ASK_RATE_LIMIT_PER_MIN = Math.max(1, Number(process.env.ASK_RATE_LIMIT_PER_MIN) || 15);

// Sliding-window per-IP rate limiter for /api/ai/ask
const askRateMap = new Map<string, number[]>();

function checkAskRateLimit(ip: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const windowMs = 60_000;
  const timestamps = (askRateMap.get(ip) || []).filter((ts) => now - ts < windowMs);

  if (timestamps.length >= ASK_RATE_LIMIT_PER_MIN) {
    const oldest = timestamps[0];
    const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
    askRateMap.set(ip, timestamps);
    return { allowed: false, retryAfterSec };
  }

  timestamps.push(now);
  askRateMap.set(ip, timestamps);
  return { allowed: true, retryAfterSec: 0 };
}

function injectOpenGraphMeta(html: string, slug: string, baseUrl: string): string {
  const doc = getPostBySlug(slug);
  if (!doc) return html;

  const title = escapeHtml(`${doc.docTitle} — ${doc.author.name} | Linkbud`);
  const description = escapeHtml(doc.docDescription || doc.postText.slice(0, 160));
  const canonicalUrl = escapeHtml(`${baseUrl}/v/${doc.slug}`);
  const ogImage = escapeHtml(`${baseUrl}/og/${doc.slug}.png`);

  let updated = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${title}</title>`);
  updated = updated.replace(
    /<meta\b[^>]*name="description"[^>]*>/i,
    `<meta name="description" content="${description}" />`
  );
  updated = updated.replace(
    /<meta\b[^>]*property="og:title"[^>]*>/i,
    `<meta property="og:title" content="${title}" />`
  );
  updated = updated.replace(
    /<meta\b[^>]*property="og:description"[^>]*>/i,
    `<meta property="og:description" content="${description}" />`
  );
  updated = updated.replace(
    /<meta\b[^>]*property="og:type"[^>]*>/i,
    `<meta property="og:type" content="article" />`
  );
  updated = updated.replace(
    /<meta\b[^>]*property="og:image"[^>]*>/i,
    `<meta property="og:image" content="${ogImage}" />`
  );
  updated = updated.replace(
    /<meta\b[^>]*name="twitter:card"[^>]*>/i,
    `<meta name="twitter:card" content="summary_large_image" />`
  );
  updated = updated.replace(
    '</head>',
    `  <meta property="og:url" content="${canonicalUrl}" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta name="twitter:title" content="${title}" />
    <meta name="twitter:description" content="${description}" />
    <meta name="twitter:image" content="${ogImage}" />
    <meta name="author" content="${escapeHtml(doc.author.name)}" />
  </head>`
  );

  return updated;
}

async function startServer() {
  await validateModelChainOnStartup();

  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '1.5mb' }));

  app.get('/api/ai/models', (_req, res) => {
    res.json(getModelChainInfo());
  });

  // 1. SSRF-protected GitHub/GitLab/URL Markdown fetcher (untouched)
  app.post('/api/markdown/fetch', async (req, res) => {
    try {
      const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
      if (!url) {
        res.status(400).json({ error: 'Please provide a GitHub, GitLab, or HTTPS Markdown URL.' });
        return;
      }
      const result = await fetchExternalMarkdown(url);
      res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to fetch Markdown from that URL.';
      res.status(400).json({ error: message });
    }
  });

  // 2. Gemini Feature 1: AI Slide Planner
  app.post('/api/ai/plan-slides', async (req, res) => {
    try {
      const markdown = typeof req.body?.markdown === 'string' ? req.body.markdown : '';
      const docTitle = typeof req.body?.docTitle === 'string' ? req.body.docTitle : 'Markdown Document';
      const shareUrl = typeof req.body?.shareUrl === 'string' ? req.body.shareUrl : undefined;

      if (!markdown.trim()) {
        res.status(400).json({ error: 'Provide or import Markdown content before planning slides.' });
        return;
      }

      const { slides, modelUsed } = await planSlidesFromMarkdown({ markdown, docTitle, shareUrl });
      res.json({ slides, modelUsed });
    } catch (err) {
      const safe = getSafeGeminiErrorResponse(err);
      res.status(safe.status).json({ error: safe.error });
    }
  });

  // 3. Gemini Feature 3: LinkedIn Post Writer with 3 Variants
  app.post('/api/ai/generate-post', async (req, res) => {
    try {
      const markdown = typeof req.body?.markdown === 'string' ? req.body.markdown : '';
      const title = typeof req.body?.title === 'string' ? req.body.title : 'Markdown Document';
      const sourceType = (req.body?.sourceType as MarkdownSourceType) || 'compose';
      const sourceLabel = typeof req.body?.sourceLabel === 'string' ? req.body.sourceLabel : 'document.md';
      const shareUrl =
        typeof req.body?.shareUrl === 'string' && req.body.shareUrl.trim()
          ? req.body.shareUrl.trim()
          : '{{SHARE_LINK}}';
      const audience =
        typeof req.body?.audience === 'string'
          ? req.body.audience
          : 'Software engineers and technical leaders';

      if (!markdown.trim()) {
        res.status(400).json({ error: 'Provide or import Markdown content before generating post variants.' });
        return;
      }

      const { variants: rawVariants, modelUsed } = await generateLinkedInPostVariants({
        markdown,
        title,
        sourceType,
        sourceLabel,
        shareUrl,
        audience,
      });

      const variants = rawVariants.map((v) => ({
        ...v,
        unicodePost: markdownToLinkedInUnicode(v.fullPost),
      }));

      res.json({ variants, modelUsed });
    } catch (err) {
      const safe = getSafeGeminiErrorResponse(err);
      res.status(safe.status).json({ error: safe.error });
    }
  });

  // 3b. Gemini Feature 3b: Revise selected post variant with feedback
  app.post('/api/ai/revise-post', async (req, res) => {
    try {
      const variant = req.body?.variant;
      const feedback = typeof req.body?.feedback === 'string' ? req.body.feedback.trim() : '';
      const markdown = typeof req.body?.markdown === 'string' ? req.body.markdown : '';
      const shareUrl =
        typeof req.body?.shareUrl === 'string' && req.body.shareUrl.trim()
          ? req.body.shareUrl.trim()
          : '{{SHARE_LINK}}';

      if (!variant || typeof variant.fullPost !== 'string') {
        res.status(400).json({ error: 'Select a post variant before regenerating with feedback.' });
        return;
      }
      if (!feedback) {
        res.status(400).json({ error: 'Enter feedback (e.g., "make it shorter") to revise the post.' });
        return;
      }

      const { variant: revisedRaw, modelUsed } = await revisePostVariant({
        variant,
        feedback: feedback.slice(0, 400),
        markdown,
        shareUrl,
      });

      res.json({
        variant: {
          ...revisedRaw,
          unicodePost: markdownToLinkedInUnicode(revisedRaw.fullPost),
        },
        modelUsed,
      });
    } catch (err) {
      const safe = getSafeGeminiErrorResponse(err);
      res.status(safe.status).json({ error: safe.error });
    }
  });

  // 4. Gemini Feature 5: Doc Quality Check before Publish
  app.post('/api/ai/review', async (req, res) => {
    try {
      const docTitle = typeof req.body?.docTitle === 'string' ? req.body.docTitle : '';
      const markdown = typeof req.body?.markdown === 'string' ? req.body.markdown : '';

      if (!markdown.trim()) {
        res.status(400).json({ error: 'Provide Markdown content before running a quality review.' });
        return;
      }

      const review = await reviewMarkdownQuality({ docTitle, markdown });
      res.json(review);
    } catch (err) {
      const safe = getSafeGeminiErrorResponse(err);
      res.status(safe.status).json({ error: safe.error });
    }
  });

  // 5. Gemini Feature 4: "Explain This Doc" Reader Assistant + Suggested Questions
  app.post('/api/ai/doc-questions', async (req, res) => {
    try {
      const slug = typeof req.body?.slug === 'string' ? req.body.slug.trim() : '';
      const doc = slug ? getPostBySlug(slug) : undefined;
      if (!doc) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }

      if (doc.suggestedQuestions && doc.suggestedQuestions.length > 0) {
        res.json({ questions: doc.suggestedQuestions, modelUsed: 'cached' });
        return;
      }

      const { questions, modelUsed } = await generateDocSuggestedQuestions({
        docTitle: doc.docTitle,
        markdown: doc.markdown,
      });
      updatePostMeta(doc.slug, { suggestedQuestions: questions });
      res.json({ questions, modelUsed });
    } catch (err) {
      const safe = getSafeGeminiErrorResponse(err);
      res.status(safe.status).json({ error: safe.error });
    }
  });

  app.post('/api/ai/ask', async (req, res) => {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const rate = checkAskRateLimit(clientIp);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({
        error: `Rate limit reached (${ASK_RATE_LIMIT_PER_MIN} questions/minute). Try again in ${rate.retryAfterSec}s.`,
      });
      return;
    }

    try {
      const slug = typeof req.body?.slug === 'string' ? req.body.slug.trim() : '';
      const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
      if (!question) {
        res.status(400).json({ error: 'Please enter a question about the document.' });
        return;
      }

      const doc = slug ? getPostBySlug(slug) : undefined;
      if (!doc) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }

      const { answer, modelUsed } = await answerDocQuestion({
        docTitle: doc.docTitle,
        markdown: doc.markdown,
        question,
      });
      res.json({ answer, modelUsed });
    } catch (err) {
      const safe = getSafeGeminiErrorResponse(err);
      res.status(safe.status).json({ error: safe.error });
    }
  });

  // 6. Per-Document 1200x630 PNG OG Image Endpoint
  app.get('/og/:slug.png', async (req, res) => {
    try {
      const slug = req.params.slug;
      const existingPath = getExistingOgImagePath(slug);
      if (existingPath) {
        res.setHeader('Content-Type', 'image/png');
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.sendFile(existingPath);
        return;
      }

      const doc = getPostBySlug(slug);
      if (!doc) {
        res.status(404).send('OG image not found');
        return;
      }

      const { ogImageUrl, keywords, pngBuffer } = await generateAndSaveOgCover({
        slug: doc.slug,
        docTitle: doc.docTitle,
        authorName: doc.author.name,
        sourceLabel: doc.sourceLabel,
        markdown: doc.markdown,
      });
      updatePostMeta(doc.slug, { ogImageUrl, ogKeywords: keywords });

      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      const createdPath = getExistingOgImagePath(slug);
      if (createdPath) {
        res.sendFile(createdPath);
        return;
      }
      res.send(pngBuffer);
    } catch (err) {
      console.error('OG image generation failed:', err);
      res.status(500).send('Unable to generate OG image');
    }
  });

  // 7. Published Docs CRUD + JSON Export/Import Persistence
  app.get('/api/posts', (_req, res) => {
    res.json({
      posts: listPosts(),
      currentUser: CURRENT_USER,
      persistence: getPersistenceStatus(),
    });
  });

  app.get('/api/docs/:slug', (req, res) => {
    const doc = getPostBySlug(req.params.slug);
    if (!doc) {
      res.status(404).json({ error: 'Rendered Markdown document not found.' });
      return;
    }
    res.json({ doc });
  });

  app.post('/api/posts', async (req, res) => {
    try {
      const markdown = typeof req.body?.markdown === 'string' ? req.body.markdown : '';
      const postText = typeof req.body?.postText === 'string' ? req.body.postText.trim() : '';
      const rawTitle = typeof req.body?.docTitle === 'string' ? req.body.docTitle.trim() : '';
      const rawDesc = typeof req.body?.docDescription === 'string' ? req.body.docDescription.trim() : '';
      const sourceType: MarkdownSourceType = ['github', 'gitlab', 'url', 'upload', 'compose'].includes(
        req.body?.sourceType
      )
        ? req.body.sourceType
        : 'compose';
      const sourceUrl =
        typeof req.body?.sourceUrl === 'string' && /^https:\/\//i.test(req.body.sourceUrl.trim())
          ? req.body.sourceUrl.trim()
          : undefined;
      const sourceLabel =
        typeof req.body?.sourceLabel === 'string' && req.body.sourceLabel.trim()
          ? req.body.sourceLabel.trim().slice(0, 120)
          : 'Direct Markdown';
      const hashtags = Array.isArray(req.body?.hashtags)
        ? req.body.hashtags
            .filter((t: unknown): t is string => typeof t === 'string')
            .map((t: string) => t.replace(/^#/, '').replace(/[^a-zA-Z0-9_]/g, '').trim())
            .filter(Boolean)
            .slice(0, 6)
        : [];
      const plannedSlides = Array.isArray(req.body?.plannedSlides) ? req.body.plannedSlides : undefined;

      if (!markdown.trim()) {
        res.status(400).json({ error: 'Markdown content cannot be empty.' });
        return;
      }

      const extracted = extractMarkdownMetadata(markdown, sourceLabel);
      const docTitle = rawTitle || extracted.title;
      const docDescription = rawDesc || extracted.description;
      const slug = createSlug(docTitle);

      // Generate per-document 1200x630 PNG OG cover with Gemini-extracted keywords
      const { ogImageUrl, keywords, modelUsed } = await generateAndSaveOgCover({
        slug,
        docTitle,
        authorName: CURRENT_USER.name,
        sourceLabel,
        markdown,
      });

      const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'https';
      const host = (req.headers['x-forwarded-host'] as string) || req.get('host') || `localhost:${PORT}`;
      const realShareUrl = `${proto}://${host}/v/${slug}`;
      const resolvedPostText = (
        postText ||
        `Published a rendered Markdown guide: ${docTitle}. Read the formatted document at ${realShareUrl}.`
      ).replace(/\{\{SHARE_LINK\}\}/g, realShareUrl);

      const newPost: MarkdownDocPost = {
        id: `post-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        slug,
        author: CURRENT_USER,
        postText: resolvedPostText,
        hashtags,
        docTitle,
        docDescription,
        markdown,
        sourceType,
        sourceUrl,
        sourceLabel,
        createdAt: new Date().toISOString(),
        ogKeywords: keywords,
        ogImageUrl,
        plannedSlides,
      };

      const saved = addPost(newPost);
      res.status(201).json({ post: saved, modelUsed });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to publish document.';
      res.status(500).json({ error: message });
    }
  });

  app.delete('/api/posts/:id', (req, res) => {
    const removed = deletePost(req.params.id);
    if (!removed) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    res.json({ ok: true });
  });

  app.get('/api/store/export', (_req, res) => {
    const data = exportStoreJson();
    res.setHeader('Content-Disposition', 'attachment; filename="linkbud-docs-export.json"');
    res.json(data);
  });

  app.post('/api/store/import', (req, res) => {
    try {
      const postsArray = Array.isArray(req.body?.posts) ? req.body.posts : req.body;
      const merged = importStorePosts(postsArray);
      res.json({ posts: merged });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Invalid JSON backup file.';
      res.status(400).json({ error: message });
    }
  });

  // 8. Vite Dev Middleware / Production Static Serving + Dynamic OpenGraph for /v/:slug
  if (!IS_PROD) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'custom',
    });
    app.use(vite.middlewares);

    app.get('*', async (req, res, next) => {
      try {
        const url = req.originalUrl;
        const templatePath = path.resolve(process.cwd(), 'index.html');
        let html = fs.readFileSync(templatePath, 'utf-8');
        html = await vite.transformIndexHtml(url, html);

        const match = url.match(/^\/v\/([a-zA-Z0-9_-]+)/);
        if (match) {
          const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'https';
          const host = (req.headers['x-forwarded-host'] as string) || req.get('host') || `localhost:${PORT}`;
          html = injectOpenGraphMeta(html, match[1], `${proto}://${host}`);
        }

        res.status(200).set({ 'Content-Type': 'text/html' }).end(html);
      } catch (err) {
        next(err);
      }
    });
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir, { index: false }));

    app.get('*', (req, res) => {
      const indexPath = path.resolve(distDir, 'index.html');
      let html = fs.readFileSync(indexPath, 'utf-8');

      const match = req.originalUrl.match(/^\/v\/([a-zA-Z0-9_-]+)/);
      if (match) {
        const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'https';
        const host = (req.headers['x-forwarded-host'] as string) || req.get('host') || `localhost:${PORT}`;
        html = injectOpenGraphMeta(html, match[1], `${proto}://${host}`);
      }

      res.status(200).set({ 'Content-Type': 'text/html' }).end(html);
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Linkbud server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Linkbud server:', err);
  process.exit(1);
});
