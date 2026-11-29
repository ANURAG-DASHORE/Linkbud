# Linkbud

**Turn Markdown into LinkedIn posts, carousels and shareable pages.**

Linkbud converts GitHub, GitLab, remote URL, and uploaded `.md` files into three LinkedIn-compatible outputs:
1. **Swipeable Carousel PDF (`4:5`)** — Upload natively into a LinkedIn post so formatted headings, tables, and code blocks appear directly inside the feed.
2. **Unicode-Formatted Post Text** — Preserves bold, italic, monospace, and bullet formatting inside LinkedIn post copy.
3. **Public Rendered Viewer (`/v/:slug`)** — Serves the full interactive Markdown page with a custom 1200×630 PNG OpenGraph preview card.

---

## Gemini Features (Server-Side Only, Resilient Fallback Chain)

All Gemini calls run strictly on the Express backend via `@google/genai` through a shared `callGeminiWithRetry` helper (`responseSchema` structured JSON outputs, 2 retries per model on 429/503/timeouts, a 90s per-model circuit breaker after 2 consecutive 503/429 errors, a 45s total request cap, startup validation via `client.models.list()`, and `GET /api/ai/models` to inspect chain and cooldown status):

1. **AI Slide Planner (`POST /api/ai/plan-slides`)**  
   Plans a 6–10 slide `4:5` LinkedIn Carousel deck starting with a hook/title slide, middle bullet/code/table slides (copying source code blocks and tables verbatim), and a final CTA slide with the share link. Automatically falls back to the deterministic section splitter if Gemini is unavailable.
2. **Per-Document 1200×630 OG Image (`GET /og/:slug.png`)**  
   On publish, Gemini extracts 3 topic keywords and an accent color, and the server renders a bespoke 1200×630 PNG cover via `@resvg/resvg-js`. Dynamic `og:image`, `og:type="article"`, and `twitter:card="summary_large_image"` tags are injected into `/v/:slug`.
3. **LinkedIn Post Writer with 3 Variants (`POST /api/ai/generate-post` & `/api/ai/revise-post`)**  
   Generates **Technical**, **Storytelling**, and **Concise** post variants in a single call with the share link embedded, formats them via the Unicode formatter, and supports **"Regenerate with feedback"** (e.g., *"make it shorter"*).
4. **"Explain This Doc" Reader Assistant (`POST /api/ai/ask` & `/api/ai/doc-questions`)**  
   Adds a grounded Q&A assistant and 3 Gemini-generated suggested question chips on every `/v/:slug` viewer page. Answers strictly from the document, caps context size, and enforces per-IP rate limiting.
5. **Pre-Publish Quality Review (`POST /api/ai/review`)**  
   Inspects Markdown for broken links, missing title, oversized code blocks that will clip on slides, and unclear openings—returning a checklist with one-click **"Apply suggestion"** fixes where safe.

---

## Environment Variables

Configure these in your environment or Settings > Secrets (see `.env.example`):

- `GEMINI_API_KEY` — Required for all server-side Gemini features.
- `GEMINI_MODEL_CHAIN` — Comma-separated fallback chain tried in order, keeping stable models first and preview models last (default: `gemini-4-hydrogen,gemini-4-carbon,gemini-4-argon,gemini-3.8-flash,gemini-3-flash-preview`). Validated at startup against `client.models.list()` and inspectable at `GET /api/ai/models`.
- `PORT` — HTTP server port (defaults to `3000`).
- `GEMINI_TIMEOUT_MS` — Per-attempt timeout in ms (defaults to `25000`, capped at `45000`ms total across retries and fallback models).
- `ASK_RATE_LIMIT_PER_MIN` — Per-IP rate limit on `/api/ai/ask` (defaults to `15`).

---

## Running & Building

```bash
npm install
npm run dev        # Development server (Express + Vite)
npm run lint       # TypeScript strict check
npm run build      # Production Vite bundle
NODE_ENV=production npm start
```
