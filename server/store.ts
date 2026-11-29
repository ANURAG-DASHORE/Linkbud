import fs from 'node:fs';
import path from 'node:path';
import type { AuthorProfile, MarkdownDocPost, PlannedSlide } from '../src/types';

const SEED_DIR = path.resolve(process.cwd(), 'data');
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : SEED_DIR;
const STORE_PATH = path.resolve(DATA_DIR, 'linkbud-store.json');
const SEED_STORE_PATH = path.resolve(SEED_DIR, 'linkbud-store.json');
const LEGACY_STORE_PATH = path.resolve(SEED_DIR, 'marklink-store.json');

if (
  !STORE_PATH.startsWith(DATA_DIR + path.sep) ||
  !SEED_STORE_PATH.startsWith(SEED_DIR + path.sep) ||
  !LEGACY_STORE_PATH.startsWith(SEED_DIR + path.sep)
) {
  throw new Error('Invalid store path configuration');
}

export const CURRENT_USER: AuthorProfile = {
  id: 'author-alex',
  name: 'Alex Chen',
  headline: 'Principal Systems Engineer · Distributed Infrastructure & Developer Tooling',
  company: 'Vektor Labs',
  avatarUrl: '/src/assets/images/avatar_alex_chen_1795935322522.jpg',
};

const SEED_POSTS: MarkdownDocPost[] = [
  {
    id: 'post-zero-downtime-pg',
    slug: 'zero-downtime-postgres-migrations',
    author: CURRENT_USER,
    postText:
      'Most production outages during schema migrations happen because teams treat DDL changes as a single deploy step.\n\nWe documented our 4-phase expand-and-contract playbook straight from our engineering repo so any backend team can adopt lock-free migrations without maintenance windows.',
    hashtags: ['PostgreSQL', 'SystemsEngineering', 'DatabaseMigrations', 'Backend'],
    docTitle: 'Zero-Downtime PostgreSQL Schema Migrations Playbook',
    docDescription:
      'A 4-phase expand-and-contract checklist for lock-free table alterations, backfill batching, and safe constraint validation in PostgreSQL.',
    sourceType: 'github',
    sourceUrl: 'https://github.com/vektor-labs/infra-playbooks/blob/main/docs/postgres-zero-downtime.md',
    sourceLabel: 'vektor-labs/infra-playbooks/docs/postgres-zero-downtime.md',
    createdAt: '2026-11-28T16:20:00.000Z',
    ogKeywords: ['PostgreSQL', 'Zero-Downtime', 'Migrations'],
    ogImageUrl: '/og/zero-downtime-postgres-migrations.png',
    suggestedQuestions: [
      'Why should constraints be added with NOT VALID first?',
      'What are the four phases of the expand-and-contract pattern?',
      'How do lock_timeout and statement_timeout prevent query pileups?',
    ],
    markdown: `# Zero-Downtime PostgreSQL Schema Migrations

Modern SaaS teams deploy 10–40 times a day, yet a single blocking \`ALTER TABLE\` can queue every application query behind an \`ACCESS EXCLUSIVE\` lock.

## The Core Rule: Expand & Contract

Never rename, drop, or rewrite a column in a single release. Split every breaking change into four safe phases:

| Phase | Operation | Lock Impact | Rollback Safety |
| :--- | :--- | :--- | :--- |
| 1. Expand | Add nullable column / new index \`CONCURRENTLY\` | Metadata only (< 5ms) | Instant |
| 2. Dual-Write | App writes old + new columns | None | Instant |
| 3. Backfill | Chunked updates (2,000 rows/tx) | Row-level only | Resumable |
| 4. Contract | Switch reads, drop old column later | Metadata only | Verify 48h first |

## Mandatory Guardrails in CI

Always wrap migration sessions with strict timeouts so a slow background query never causes a pileup:

\`\`\`sql
SET lock_timeout = '2s';
SET statement_timeout = '15s';

ALTER TABLE billing_events
  ADD CONSTRAINT chk_currency_len
  CHECK (char_length(currency) = 3) NOT VALID;

ALTER TABLE billing_events
  VALIDATE CONSTRAINT chk_currency_len;
\`\`\`

## Pre-Merge Checklist

- [x] Indexes use \`CREATE INDEX CONCURRENTLY\` outside transaction blocks
- [x] Foreign keys added with \`NOT VALID\` then validated separately
- [x] Backfill scripts pause 100ms between batches when replication lag > 50MB
- [ ] Old column dropped only after two full release cycles

> Tip: Treat your migration files like public API contracts—backward compatibility across N-1 and N application pods is non-negotiable.`,
  },
  {
    id: 'post-gitlab-ci-caching',
    slug: 'gitlab-monorepo-ci-pipeline-speedup',
    author: {
      id: 'author-priya',
      name: 'Priya Nair',
      headline: 'Developer Relations Lead · CI/CD & Cloud Native Workflows',
      company: 'RelayCloud',
      avatarUrl: '/src/assets/images/avatar_priya_nair_1795935323291.jpg',
    },
    postText:
      'Cut our GitLab monorepo CI wall-clock time from 19 minutes down to 3m 40s without buying larger runners.\n\nRead the full formatted spec with YAML cache keys and measured runner benchmarks.',
    hashtags: ['GitLab', 'DevOps', 'Monorepo', 'CICD'],
    docTitle: 'Trimming GitLab Monorepo CI from 19m to 3m 40s',
    docDescription:
      'Practical GitLab CI optimizations: path-scoped rules, content-addressed pnpm store caching, and parallel test sharding.',
    sourceType: 'gitlab',
    sourceUrl: 'https://gitlab.com/relaycloud/platform-handbook/-/blob/main/ci/monorepo-speedup.md',
    sourceLabel: 'relaycloud/platform-handbook/-/blob/main/ci/monorepo-speedup.md',
    createdAt: '2026-11-28T11:45:00.000Z',
    ogKeywords: ['GitLab CI', 'Monorepo', 'Caching'],
    ogImageUrl: '/og/gitlab-monorepo-ci-pipeline-speedup.png',
    suggestedQuestions: [
      'How did content-addressed pnpm caching improve the cache hit rate?',
      'Which jobs should stay un-gated even when using rules:changes?',
      'What was the 30-day median reduction in runner minutes per day?',
    ],
    markdown: `# Trimming GitLab Monorepo CI from 19m to 3m 40s

Slow CI pipelines silently tax every engineering team. Here are the three changes that eliminated 80% of our wasted compute.

## 1. Content-Addressed Dependency Caching

Key your cache strictly on \`pnpm-lock.yaml\` so feature branches inherit warm caches from \`main\`:

\`\`\`yaml
variables:
  PNPM_STORE_PATH: ".pnpm-store"

cache:
  key:
    files:
      - pnpm-lock.yaml
  paths:
    - .pnpm-store
  policy: pull-push
\`\`\`

## 2. Path-Scoped \`rules:changes\`

Stop rebuilding the docs site and Rust worker when a PR only edits \`apps/web/**\`.

1. Extract shared packages into explicit \`changes:\` lists.
2. Always run full suites on \`main\` and merge trains.
3. Keep fast lint + typecheck jobs un-gated (< 25s).

## Measured Results (30-Day Median)

| Metric | Before | After | Delta |
| :--- | :---: | :---: | :---: |
| Median Pipeline Time | 19m 12s | 3m 40s | -80.9% |
| Runner Minutes / Day | 4,180 | 910 | -78.2% |
| Cache Hit Rate | 34% | 93% | +59 pts |`,
  },
  {
    id: 'post-rfc-api-versioning',
    slug: 'rfc-date-based-api-versioning',
    author: {
      id: 'author-marcus',
      name: 'Marcus Vance',
      headline: 'Staff Platform Architect · Open Source Maintainer',
      company: 'Northstar OSS',
      avatarUrl: '/src/assets/images/avatar_marcus_vance_1795935324685.jpg',
    },
    postText:
      'Why we moved away from /v1 and /v2 URL prefixes toward date-pinned API versions.\n\nInspect the architectural decision record, header negotiation flow, and compatibility gate trade-offs.',
    hashtags: ['APIDesign', 'SoftwareArchitecture', 'RFC', 'PlatformEngineering'],
    docTitle: 'RFC-014: Date-Pinned API Versioning & Compatibility Gates',
    docDescription:
      'Architectural decision record comparing URL path versioning vs header-pinned date versions with automated response transformers.',
    sourceType: 'upload',
    sourceLabel: 'RFC-014-api-versioning.md',
    createdAt: '2026-11-27T19:10:00.000Z',
    ogKeywords: ['API Design', 'Versioning', 'RFC-014'],
    ogImageUrl: '/og/rfc-date-based-api-versioning.png',
    suggestedQuestions: [
      'How does X-Api-Version override an account default version?',
      'What happens inside the compatibility gate chain during a request?',
      'What is the minimum deprecation window policy in this RFC?',
    ],
    markdown: `# RFC-014: Date-Pinned API Versioning

**Status:** Accepted · **Reviewers:** Platform API Guild

## Context

Maintaining \`/v1/\` and \`/v2/\` route trees forces engineers to duplicate business logic even when a breaking change affects only 1 out of 40 endpoints.

## Decision

Adopt a single canonical route namespace (\`/api/*\`) paired with an optional \`X-Api-Version: YYYY-MM-DD\` request header.

### Compatibility Matrix

* **Default Version:** Accounts pin their initial creation date automatically.
* **Header Override:** Clients may test upcoming changes per-request via \`X-Api-Version: 2026-11-01\`.
* **Deprecation Window:** Minimum 12 months notice with \`Sunset\` HTTP headers.

### Request Lifecycle

\`\`\`text
Client Request (X-Api-Version: 2026-06-01)
   │
   ▼
Latest Core Handler (2026-11-28 schema)
   │
   ▼
Compatibility Gate Chain (reverse chronological adapters)
   │
   ▼
Serialized Response matching 2026-06-01 contract
\`\`\`

## Trade-offs

* **Pros:** Zero route duplication; gradual upgrades per integration.
* **Cons:** Requires disciplined schema transformation tests for every breaking release.`,
  },
];

interface StoreSchema {
  posts: MarkdownDocPost[];
}

function readStore(): StoreSchema {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (!fs.existsSync(STORE_PATH)) {
      for (const candidatePath of [SEED_STORE_PATH, LEGACY_STORE_PATH]) {
        if (candidatePath !== STORE_PATH && fs.existsSync(candidatePath)) {
          const seedRaw = fs.readFileSync(candidatePath, 'utf8');
          const seedParsed = JSON.parse(seedRaw) as StoreSchema;
          if (Array.isArray(seedParsed.posts) && seedParsed.posts.length > 0) {
            fs.writeFileSync(STORE_PATH, JSON.stringify(seedParsed, null, 2), 'utf8');
            return seedParsed;
          }
        }
      }
      const initial: StoreSchema = { posts: SEED_POSTS };
      fs.writeFileSync(STORE_PATH, JSON.stringify(initial, null, 2), 'utf8');
      return initial;
    }
    const raw = fs.readFileSync(STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as StoreSchema;
    if (!Array.isArray(parsed.posts) || parsed.posts.length === 0) {
      const initial: StoreSchema = { posts: SEED_POSTS };
      fs.writeFileSync(STORE_PATH, JSON.stringify(initial, null, 2), 'utf8');
      return initial;
    }
    return parsed;
  } catch {
    return { posts: SEED_POSTS };
  }
}

function writeStore(data: StoreSchema): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  fs.writeFileSync(STORE_PATH, JSON.stringify(data, null, 2), 'utf8');
}

export interface PersistenceStatus {
  mode: 'local-json' | 'firestore';
  persistent: boolean;
  note: string;
}

export function getPersistenceStatus(): PersistenceStatus {
  if (process.env.DATA_DIR) {
    return {
      mode: 'local-json',
      persistent: true,
      note: 'Documents are stored in persistent app storage (DATA_DIR) across redeploys, though automatic backups are not enabled — use Export JSON to save a backup.',
    };
  }
  return {
    mode: 'local-json',
    persistent: false,
    note: 'Firestore is not configured in this environment, so Linkbud is using the local JSON store fallback. Published documents may not survive server restarts — use Export JSON to save a backup.',
  };
}

export function listPosts(): MarkdownDocPost[] {
  return readStore().posts;
}

export function getPostBySlug(slug: string): MarkdownDocPost | undefined {
  return readStore().posts.find((p) => p.slug === slug);
}

export function createSlug(title: string): string {
  const base =
    title
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, '')
      .trim()
      .replace(/\s+/g, '-')
      .slice(0, 48) || 'markdown-doc';
  const suffix = Math.random().toString(36).slice(2, 7);
  return `${base}-${suffix}`;
}

export function addPost(post: MarkdownDocPost): MarkdownDocPost {
  const store = readStore();
  store.posts.unshift(post);
  writeStore(store);
  return post;
}

export function deletePost(postId: string): boolean {
  const store = readStore();
  const next = store.posts.filter((p) => p.id !== postId);
  if (next.length === store.posts.length) return false;
  writeStore({ posts: next });
  return true;
}

export function updatePostMeta(
  slug: string,
  updates: Partial<Pick<MarkdownDocPost, 'ogImageUrl' | 'ogKeywords' | 'suggestedQuestions' | 'plannedSlides'>>
): MarkdownDocPost | null {
  const store = readStore();
  const doc = store.posts.find((p) => p.slug === slug);
  if (!doc) return null;
  Object.assign(doc, updates);
  writeStore(store);
  return doc;
}

export function exportStoreJson(): { exportedAt: string; posts: MarkdownDocPost[] } {
  return {
    exportedAt: new Date().toISOString(),
    posts: readStore().posts,
  };
}

export function importStorePosts(incoming: unknown): MarkdownDocPost[] {
  if (!Array.isArray(incoming)) {
    throw new Error('Import payload must contain a "posts" array.');
  }
  const current = readStore();
  const existingSlugs = new Set(current.posts.map((p) => p.slug));
  const imported: MarkdownDocPost[] = [];

  for (const item of incoming) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<MarkdownDocPost>;
    if (typeof obj.markdown !== 'string' || !obj.markdown.trim()) continue;
    if (typeof obj.docTitle !== 'string' || !obj.docTitle.trim()) continue;

    const slug =
      typeof obj.slug === 'string' && /^[a-zA-Z0-9_-]+$/.test(obj.slug)
        ? obj.slug
        : createSlug(obj.docTitle);

    if (existingSlugs.has(slug)) continue;
    existingSlugs.add(slug);

    const safeDoc: MarkdownDocPost = {
      id: typeof obj.id === 'string' && obj.id ? obj.id : `post-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      slug,
      author: obj.author?.name ? obj.author : CURRENT_USER,
      postText: typeof obj.postText === 'string' ? obj.postText : '',
      hashtags: Array.isArray(obj.hashtags)
        ? obj.hashtags.filter((t): t is string => typeof t === 'string').slice(0, 6)
        : [],
      docTitle: obj.docTitle.trim().slice(0, 180),
      docDescription:
        typeof obj.docDescription === 'string'
          ? obj.docDescription.slice(0, 300)
          : 'Rendered Markdown document shared via Linkbud.',
      markdown: obj.markdown.slice(0, 500_000),
      sourceType: ['github', 'gitlab', 'url', 'upload', 'compose'].includes(obj.sourceType || '')
        ? (obj.sourceType as MarkdownDocPost['sourceType'])
        : 'compose',
      sourceUrl:
        typeof obj.sourceUrl === 'string' && /^https:\/\//i.test(obj.sourceUrl)
          ? obj.sourceUrl
          : undefined,
      sourceLabel:
        typeof obj.sourceLabel === 'string' && obj.sourceLabel ? obj.sourceLabel : 'Imported MD',
      createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : new Date().toISOString(),
      ogKeywords: Array.isArray(obj.ogKeywords) ? obj.ogKeywords.slice(0, 3) : undefined,
      ogImageUrl: `/og/${slug}.png`,
      plannedSlides: Array.isArray(obj.plannedSlides) ? (obj.plannedSlides as PlannedSlide[]) : undefined,
      suggestedQuestions: Array.isArray(obj.suggestedQuestions)
        ? obj.suggestedQuestions.filter((q): q is string => typeof q === 'string').slice(0, 3)
        : undefined,
    };

    imported.push(safeDoc);
  }

  if (imported.length === 0) {
    throw new Error('No new valid Markdown documents found in the imported JSON file.');
  }

  const merged = [...imported, ...current.posts];
  writeStore({ posts: merged });
  return merged;
}

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
