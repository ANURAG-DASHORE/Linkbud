import { Resvg } from '@resvg/resvg-js';
import fs from 'node:fs';
import path from 'node:path';
import { extractOgKeywords } from './geminiService';

const OG_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR, 'og')
  : path.resolve(process.cwd(), 'data', 'og');

function resolveSafeOgPath(slug: string): string {
  const safeSlug = slug.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeSlug) {
    throw new Error('Invalid document slug for OG image.');
  }
  const target = path.resolve(OG_DIR, `${safeSlug}.png`);
  if (!target.startsWith(OG_DIR + path.sep)) {
    throw new Error('Invalid OG path.');
  }
  return target;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function wrapTitleLines(title: string, maxCharsPerLine = 32, maxLines = 3): string[] {
  const words = title.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxCharsPerLine) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
      if (lines.length === maxLines - 1) break;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  if (lines.length === 0) return ['Untitled Markdown Document'];
  if (words.join(' ').length > lines.join(' ').length) {
    lines[lines.length - 1] = `${lines[lines.length - 1].slice(0, maxCharsPerLine - 3).trim()}...`;
  }
  return lines;
}

export async function generateAndSaveOgCover(params: {
  slug: string;
  docTitle: string;
  authorName: string;
  sourceLabel: string;
  markdown: string;
}): Promise<{ ogImageUrl: string; keywords: string[]; modelUsed: string; pngBuffer: Buffer }> {
  let keywords = ['Markdown', 'Engineering', 'Guide'];
  let accentColor = '#0A66C2';
  let modelUsed = 'fallback-static';

  try {
    const extracted = await extractOgKeywords({
      docTitle: params.docTitle,
      markdown: params.markdown,
    });
    keywords = extracted.keywords;
    accentColor = extracted.accentColor;
    modelUsed = extracted.modelUsed;
    console.log(`[OG] Cover metadata for "${params.slug}" generated with model: ${modelUsed}`);
  } catch {
    console.warn(`[OG] Gemini unavailable for "${params.slug}"; using static cover fallback`);
  }

  const titleLines = wrapTitleLines(params.docTitle, 30, 3);
  const titleSvg = titleLines
    .map(
      (line, idx) =>
        `<text x="84" y="${238 + idx * 66}" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="52" font-weight="700" fill="#0F172A">${escapeXml(line)}</text>`
    )
    .join('\n');

  const keywordsText = keywords.join('   ·   ');
  const safeSource =
    params.sourceLabel.length > 52
      ? `${params.sourceLabel.slice(0, 49)}...`
      : params.sourceLabel;

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg width="1200" height="630" viewBox="0 0 1200 630" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <pattern id="grid" width="48" height="48" patternUnits="userSpaceOnUse">
      <path d="M 48 0 L 0 0 0 48" fill="none" stroke="#E2E8F0" stroke-width="1"/>
    </pattern>
  </defs>

  <rect width="1200" height="630" fill="#F8FAFC"/>
  <rect width="1200" height="630" fill="url(#grid)" opacity="0.65"/>

  <!-- Geometric editorial corner planes -->
  <rect x="0" y="0" width="1200" height="12" fill="${escapeXml(accentColor)}"/>
  <rect x="940" y="48" width="212" height="534" rx="16" fill="#0F172A"/>
  <rect x="972" y="88" width="148" height="6" rx="3" fill="${escapeXml(accentColor)}"/>
  <rect x="972" y="114" width="110" height="6" rx="3" fill="#334155"/>
  <rect x="972" y="138" width="132" height="6" rx="3" fill="#334155"/>
  <rect x="972" y="182" width="148" height="120" rx="8" fill="#1E293B"/>
  <rect x="992" y="206" width="84" height="8" rx="4" fill="#60A5FA"/>
  <rect x="992" y="228" width="108" height="6" rx="3" fill="#94A3B8"/>
  <rect x="992" y="246" width="92" height="6" rx="3" fill="#94A3B8"/>
  <rect x="992" y="264" width="68" height="6" rx="3" fill="#64748B"/>

  <!-- Content Card -->
  <rect x="48" y="48" width="860" height="534" rx="16" fill="#FFFFFF" stroke="#E2E8F0" stroke-width="2"/>

  <!-- Brand & Source Kicker -->
  <text x="84" y="112" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="22" font-weight="700" fill="${escapeXml(accentColor)}">Linkbud</text>
  <text x="192" y="112" font-family="JetBrains Mono, DejaVu Sans Mono, monospace" font-size="18" fill="#64748B">${escapeXml(safeSource)}</text>

  <!-- Title -->
  ${titleSvg}

  <!-- Divider -->
  <line x1="84" y1="446" x2="868" y2="446" stroke="#E2E8F0" stroke-width="2"/>

  <!-- Gemini Extracted Keywords -->
  <text x="84" y="492" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="20" font-weight="600" fill="#334155">${escapeXml(keywordsText)}</text>

  <!-- Author Attribution -->
  <text x="84" y="542" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="21" font-weight="600" fill="#0F172A">${escapeXml(params.authorName)}</text>
  <text x="868" y="542" text-anchor="end" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="18" fill="#64748B">Rendered Markdown Guide</text>
</svg>`;

  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: 1200 },
    font: {
      loadSystemFonts: true,
      defaultFontFamily: 'Noto Sans',
    },
  });
  const pngBuffer = Buffer.from(resvg.render().asPng());

  try {
    if (!fs.existsSync(OG_DIR)) {
      fs.mkdirSync(OG_DIR, { recursive: true });
    }
    const outPath = resolveSafeOgPath(params.slug);
    fs.writeFileSync(outPath, pngBuffer);
  } catch {
    // Non-fatal if cache directory is ephemeral or unwritable; pngBuffer is still returned
  }

  return {
    ogImageUrl: `/og/${params.slug}.png`,
    keywords,
    modelUsed,
    pngBuffer,
  };
}

export function getExistingOgImagePath(slug: string): string | null {
  try {
    const filePath = resolveSafeOgPath(slug);
    return fs.existsSync(filePath) ? filePath : null;
  } catch {
    return null;
  }
}
