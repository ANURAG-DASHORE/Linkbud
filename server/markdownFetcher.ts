import dns from 'node:dns/promises';
import net from 'node:net';
import type { FetchMarkdownResponse, MarkdownSourceType } from '../src/types';

const MAX_MARKDOWN_BYTES = 512 * 1024; // 512 KB cap
const FETCH_TIMEOUT_MS = 8000;

function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = ip.toLowerCase();

  // Handle IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1
  if (normalized.startsWith('::ffff:')) {
    return isPrivateOrReservedIp(normalized.slice(7));
  }

  if (net.isIPv4(normalized)) {
    const parts = normalized.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a >= 224) return true; // multicast / reserved
    return false;
  }

  if (net.isIPv6(normalized)) {
    if (normalized === '::' || normalized === '::1') return true;
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // unique local
    if (normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) {
      return true; // link-local fe80::/10
    }
    if (normalized.startsWith('ff')) return true; // multicast
    return false;
  }

  return true;
}

async function assertSafePublicHttpsUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Please enter a valid URL starting with https://');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('Only HTTPS URLs are supported when importing external Markdown.');
  }

  if (parsed.username || parsed.password) {
    throw new Error('URLs containing embedded credentials are not allowed.');
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error('Local or internal network URLs cannot be imported.');
  }

  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('Private or loopback IP addresses cannot be imported.');
    }
    return parsed;
  }

  let records: { address: string }[];
  try {
    records = await dns.lookup(host, { all: true });
  } catch {
    throw new Error(`Could not resolve host "${host}". Check the URL and try again.`);
  }

  if (!records.length || records.some((r) => isPrivateOrReservedIp(r.address))) {
    throw new Error('The target host resolved to a restricted network address.');
  }

  return parsed;
}

function normalizeGitMarkdownUrl(inputUrl: string): {
  rawUrl: string;
  sourceType: MarkdownSourceType;
  sourceLabel: string;
} {
  const url = new URL(inputUrl.trim());
  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split('/').filter(Boolean);

  // GitHub web blob URL -> raw.githubusercontent.com
  if (host === 'github.com' || host === 'www.github.com') {
    if (segments.length >= 5 && segments[2] === 'blob') {
      const [owner, repo, , branch, ...fileParts] = segments;
      const filePath = fileParts.join('/');
      return {
        rawUrl: `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${filePath}`,
        sourceType: 'github',
        sourceLabel: `${owner}/${repo}/${filePath}`,
      };
    }
    if (segments.length === 2) {
      const [owner, repo] = segments;
      return {
        rawUrl: `https://raw.githubusercontent.com/${owner}/${repo}/HEAD/README.md`,
        sourceType: 'github',
        sourceLabel: `${owner}/${repo}/README.md`,
      };
    }
  }

  if (host === 'raw.githubusercontent.com') {
    const label = segments.length >= 2 ? `${segments[0]}/${segments[1]}/${segments.slice(3).join('/')}` : url.pathname;
    return {
      rawUrl: url.toString(),
      sourceType: 'github',
      sourceLabel: label,
    };
  }

  if (host === 'gist.github.com' && segments.length >= 2) {
    const [owner, gistId] = segments;
    return {
      rawUrl: `https://gist.githubusercontent.com/${owner}/${gistId}/raw`,
      sourceType: 'github',
      sourceLabel: `gist/${owner}/${gistId}`,
    };
  }

  if (host === 'gist.githubusercontent.com') {
    return {
      rawUrl: url.toString(),
      sourceType: 'github',
      sourceLabel: `gist/${segments.slice(0, 2).join('/')}`,
    };
  }

  // GitLab blob URL -> raw URL
  if (host === 'gitlab.com' || host === 'www.gitlab.com') {
    const blobIndex = url.pathname.indexOf('/-/blob/');
    if (blobIndex !== -1) {
      const rawPath = url.pathname.replace('/-/blob/', '/-/raw/');
      const rawUrl = `https://gitlab.com${rawPath}`;
      return {
        rawUrl,
        sourceType: 'gitlab',
        sourceLabel: rawPath.replace(/^\//, ''),
      };
    }
    const rawIndex = url.pathname.indexOf('/-/raw/');
    if (rawIndex !== -1) {
      return {
        rawUrl: url.toString(),
        sourceType: 'gitlab',
        sourceLabel: url.pathname.replace(/^\//, ''),
      };
    }
    if (segments.length >= 2) {
      return {
        rawUrl: `https://gitlab.com/${segments.join('/')}/-/raw/HEAD/README.md`,
        sourceType: 'gitlab',
        sourceLabel: `${segments.join('/')}/README.md`,
      };
    }
  }

  return {
    rawUrl: url.toString(),
    sourceType: 'url',
    sourceLabel: `${host}${url.pathname.length > 44 ? url.pathname.slice(0, 44) + '...' : url.pathname}`,
  };
}

export function extractMarkdownMetadata(markdown: string, fallbackName = 'Untitled Markdown Document'): {
  title: string;
  description: string;
} {
  const lines = markdown.split(/\r?\n/);
  let title = '';
  const bodyLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!title) {
      const h1Match = trimmed.match(/^#\s+(.+)$/);
      if (h1Match) {
        title = h1Match[1].replace(/[`*_~]/g, '').trim();
        continue;
      }
    }
    if (
      trimmed &&
      !trimmed.startsWith('#') &&
      !trimmed.startsWith('```') &&
      !trimmed.startsWith('![') &&
      !trimmed.startsWith('---') &&
      !trimmed.startsWith('|')
    ) {
      bodyLines.push(trimmed.replace(/[`*_>\[\]]/g, '').trim());
    }
    if (bodyLines.join(' ').length > 180) break;
  }

  if (!title) {
    title = fallbackName.split('/').pop()?.replace(/\.(md|markdown)$/i, '') || fallbackName;
  }

  const description =
    bodyLines.join(' ').slice(0, 165).trim() ||
    'Rendered Markdown document shared via Linkbud.';

  return { title, description };
}

export async function fetchExternalMarkdown(inputUrl: string): Promise<FetchMarkdownResponse> {
  await assertSafePublicHttpsUrl(inputUrl);
  const normalized = normalizeGitMarkdownUrl(inputUrl);

  let currentUrl = normalized.rawUrl;
  let finalResponse: Response | null = null;

  for (let hop = 0; hop < 3; hop++) {
    const safeParsed = await assertSafePublicHttpsUrl(currentUrl);
    const res = await fetch(safeParsed.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {
        Accept: 'text/markdown, text/plain;q=0.9, */*;q=0.1',
        'User-Agent': 'Linkbud-Fetcher/1.0',
      },
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) {
        throw new Error('Upstream server returned a redirect without a destination.');
      }
      currentUrl = new URL(location, safeParsed).toString();
      continue;
    }

    finalResponse = res;
    break;
  }

  if (!finalResponse) {
    throw new Error('Too many redirects while fetching the Markdown file.');
  }

  if (!finalResponse.ok) {
    if (finalResponse.status === 404) {
      throw new Error('Markdown file not found (404). Make sure the repository/file is public and the branch/path is correct.');
    }
    throw new Error(`Failed to fetch Markdown (HTTP ${finalResponse.status}).`);
  }

  const contentType = (finalResponse.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/html')) {
    throw new Error(
      'That URL returned an HTML webpage instead of raw Markdown. Try linking directly to a .md file on GitHub, GitLab, or raw URL.'
    );
  }

  const contentLengthHeader = finalResponse.headers.get('content-length');
  if (contentLengthHeader && Number(contentLengthHeader) > MAX_MARKDOWN_BYTES) {
    throw new Error('Markdown file exceeds the 512 KB size limit.');
  }

  const buffer = await finalResponse.arrayBuffer();
  if (buffer.byteLength > MAX_MARKDOWN_BYTES) {
    throw new Error('Markdown file exceeds the 512 KB size limit.');
  }

  const markdown = new TextDecoder('utf-8').decode(buffer);
  if (!markdown.trim()) {
    throw new Error('The imported Markdown file is empty.');
  }

  const meta = extractMarkdownMetadata(markdown, normalized.sourceLabel);

  return {
    markdown,
    title: meta.title,
    description: meta.description,
    sourceType: normalized.sourceType,
    resolvedRawUrl: currentUrl,
    sourceLabel: normalized.sourceLabel,
  };
}
