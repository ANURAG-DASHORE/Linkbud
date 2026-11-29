import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  FileUp,
  GitBranch,
  Globe,
  Layers,
  Link as LinkIcon,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  Wand2,
} from 'lucide-react';
import type {
  DocReviewIssue,
  DocReviewResult,
  MarkdownDocPost,
  MarkdownSourceType,
  PlannedSlide,
  PostVariant,
} from '../types';
import {
  buildLinkedInShareIntent,
  estimateReadingMinutes,
  getShareableDocUrl,
} from '../utils/format';
import { markdownToLinkedInUnicode, splitMarkdownIntoSlides } from '../utils/linkedinFormatter';
import { exportMarkdownCarouselPdf, exportPlannedCarouselPdf } from '../utils/carouselPdf';
import { MarkdownRenderer } from './MarkdownRenderer';

interface StudioViewProps {
  persistenceNote?: string | null;
  onPublished: (post: MarkdownDocPost) => void;
  onOpenStandalone: (slug: string) => void;
}

const DEFAULT_MARKDOWN = `# Event-Driven Outbox Pattern in TypeScript

Reliability in microservice architectures breaks down when you update your database and publish a message to Kafka or RabbitMQ in two separate non-atomic calls.

## Why Dual Writes Fail

| Failure Mode | Database State | Event Broker | Result |
| :--- | :--- | :--- | :--- |
| Broker timeout | Committed | Missing | Silent data drift |
| Process crash | Committed | Missing | Broken downstream state |
| DB rollback after publish | Rolled back | Delivered | Ghost events |

## The Transactional Outbox Fix

Write domain state and the outbox event inside the **exact same SQL transaction**, then relay asynchronously:

\`\`\`sql
BEGIN;
  INSERT INTO invoices (id, amount_cents, status)
  VALUES ('inv_902', 4900, 'issued');

  INSERT INTO outbox_events (id, topic, payload)
  VALUES ('evt_441', 'invoice.issued', '{"invoiceId":"inv_902"}');
COMMIT;
\`\`\`

## Key Takeaways

- [x] Zero distributed 2PC locks required
- [x] Guaranteed at-least-once delivery with idempotent consumers
- [ ] Pair with a lightweight CDC worker or 500ms polling batch`;

interface CachedDocStudioState {
  variants: PostVariant[];
  variantsModelUsed: string | null;
  selectedVariantIdx: number;
  plannedSlides: PlannedSlide[] | null;
  slidesModelUsed: string | null;
  activeSlideIdx: number;
  reviewResult: DocReviewResult | null;
}

function toFriendlyGeminiError(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const msg = raw.trim();
  if (
    !msg ||
    msg.startsWith('{') ||
    msg.includes('"error"') ||
    /\b(500|502|503|504|overloaded|unavailable|timed out|timeout|failed to fetch)\b/i.test(msg)
  ) {
    return 'Gemini is overloaded. Please try again in a few seconds.';
  }
  return msg;
}

export const StudioView: React.FC<StudioViewProps> = ({
  persistenceNote,
  onPublished,
  onOpenStandalone,
}) => {
  // Step 1: Import state
  const [sourceMode, setSourceMode] = useState<MarkdownSourceType>('github');
  const [importUrl, setImportUrl] = useState('');
  const [fetchingUrl, setFetchingUrl] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const [docTitle, setDocTitle] = useState('Event-Driven Outbox Pattern in TypeScript');
  const [docDescription, setDocDescription] = useState(
    'Eliminate dual-write bugs between PostgreSQL and message brokers using the transactional outbox pattern.'
  );
  const [sourceLabel, setSourceLabel] = useState('outbox-pattern.md');
  const [sourceUrl, setSourceUrl] = useState<string | undefined>(undefined);
  const [markdown, setMarkdown] = useState(DEFAULT_MARKDOWN);

  // Step 2: Gemini Studio state
  const [studioTab, setStudioTab] = useState<'variants' | 'slides' | 'review'>('variants');
  const [audience, setAudience] = useState('Backend engineers and technical leaders');

  // 2a: Post Variants + Feedback
  const [variants, setVariants] = useState<PostVariant[]>([]);
  const [variantsModelUsed, setVariantsModelUsed] = useState<string | null>(null);
  const [selectedVariantIdx, setSelectedVariantIdx] = useState(0);
  const [generatingVariants, setGeneratingVariants] = useState(false);
  const [variantsError, setVariantsError] = useState<string | null>(null);
  const [lastVariantsAction, setLastVariantsAction] = useState<'generate' | 'revise'>('generate');
  const [feedbackInput, setFeedbackInput] = useState('');
  const [revisingVariant, setRevisingVariant] = useState(false);
  const [variantsBusy, setVariantsBusy] = useState(false);

  // 2b: AI Slide Planner
  const [plannedSlides, setPlannedSlides] = useState<PlannedSlide[] | null>(null);
  const [slidesModelUsed, setSlidesModelUsed] = useState<string | null>(null);
  const [planningSlides, setPlanningSlides] = useState(false);
  const [slidesBusy, setSlidesBusy] = useState(false);
  const [slidePlanNotice, setSlidePlanNotice] = useState<string | null>(null);
  const [activeSlideIdx, setActiveSlideIdx] = useState(0);

  // 2c: Quality Review
  const [reviewResult, setReviewResult] = useState<DocReviewResult | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [appliedFixes, setAppliedFixes] = useState<Record<string, boolean>>({});

  // Step 3: Publish state
  const [postText, setPostText] = useState(
    'Most dual-write bugs happen when teams update a database and emit a queue event in two separate calls.\n\nHere is our concise transactional outbox guide with SQL examples and failure-mode tables.'
  );
  const [hashtagsText, setHashtagsText] = useState('SystemDesign, TypeScript, BackendEngineering');
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [publishedPost, setPublishedPost] = useState<MarkdownDocPost | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [copyWarning, setCopyWarning] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const docCacheRef = useRef<Record<string, CachedDocStudioState>>({});

  const docCacheKey = sourceUrl
    ? `url:${sourceUrl}`
    : `${sourceMode}:${sourceLabel || docTitle || 'draft'}`;

  useEffect(() => {
    if (!generatingVariants && !revisingVariant) {
      setVariantsBusy(false);
      return;
    }
    const timer = setTimeout(() => setVariantsBusy(true), 3500);
    return () => clearTimeout(timer);
  }, [generatingVariants, revisingVariant]);

  useEffect(() => {
    if (!planningSlides) {
      setSlidesBusy(false);
      return;
    }
    const timer = setTimeout(() => setSlidesBusy(true), 3500);
    return () => clearTimeout(timer);
  }, [planningSlides]);

  useEffect(() => {
    if (!reviewing) {
      setReviewBusy(false);
      return;
    }
    const timer = setTimeout(() => setReviewBusy(true), 3500);
    return () => clearTimeout(timer);
  }, [reviewing]);

  const switchDocCache = (nextKey: string) => {
    docCacheRef.current[docCacheKey] = {
      variants,
      variantsModelUsed,
      selectedVariantIdx,
      plannedSlides,
      slidesModelUsed,
      activeSlideIdx,
      reviewResult,
    };
    const cached = docCacheRef.current[nextKey];
    if (cached) {
      setVariants(cached.variants);
      setVariantsModelUsed(cached.variantsModelUsed);
      setSelectedVariantIdx(cached.selectedVariantIdx);
      setPlannedSlides(cached.plannedSlides);
      setSlidesModelUsed(cached.slidesModelUsed);
      setActiveSlideIdx(cached.activeSlideIdx);
      setReviewResult(cached.reviewResult);
    } else {
      setPlannedSlides(null);
      setSlidesModelUsed(null);
      setActiveSlideIdx(0);
      setVariants([]);
      setVariantsModelUsed(null);
      setSelectedVariantIdx(0);
      setReviewResult(null);
    }
    setVariantsError(null);
    setSlidePlanNotice(null);
    setReviewError(null);
  };

  const fallbackSlides = useMemo(
    () => splitMarkdownIntoSlides(markdown, docTitle),
    [markdown, docTitle]
  );

  const activeVariant = variants[selectedVariantIdx] || null;
  const unicodeDraft = useMemo(() => markdownToLinkedInUnicode(postText), [postText]);

  const totalSlideCount = plannedSlides ? plannedSlides.length : fallbackSlides.length;
  const safeSlideIdx = Math.min(activeSlideIdx, Math.max(0, totalSlideCount - 1));
  const currentPlannedSlide = plannedSlides?.[safeSlideIdx] || null;
  const currentFallbackSlide = fallbackSlides[safeSlideIdx];

  const handleImportFromUrl = async (targetUrl?: string) => {
    const urlToFetch = (targetUrl ?? importUrl).trim();
    if (!urlToFetch) {
      setFetchError('Enter a GitHub, GitLab, or HTTPS raw Markdown URL.');
      return;
    }
    setFetchingUrl(true);
    setFetchError(null);
    try {
      const res = await fetch('/api/markdown/fetch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: urlToFetch }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not import Markdown from URL.');

      setMarkdown(data.markdown);
      setDocTitle(data.title);
      setDocDescription(data.description);
      setSourceLabel(data.sourceLabel);
      setSourceUrl(urlToFetch);
      setSourceMode(data.sourceType);
      switchDocCache(`url:${urlToFetch}`);
      setPublishedPost(null);
    } catch (err) {
      setFetchError(err instanceof Error ? err.message : 'Unable to fetch URL.');
    } finally {
      setFetchingUrl(false);
    }
  };

  const handleFileUpload = (file: File | undefined) => {
    if (!file) return;
    if (file.size > 512 * 1024) {
      setFetchError('Please upload a Markdown file smaller than 512 KB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      if (!content.trim()) {
        setFetchError('The selected file is empty.');
        return;
      }
      setMarkdown(content);
      setSourceLabel(file.name);
      setSourceUrl(undefined);
      setSourceMode('upload');
      const headingMatch = content.match(/^#\s+(.+)$/m);
      setDocTitle(
        headingMatch
          ? headingMatch[1].replace(/[`*_~]/g, '').trim()
          : file.name.replace(/\.(md|markdown|txt)$/i, '')
      );
      setFetchError(null);
      switchDocCache(`upload:${file.name}`);
      setPublishedPost(null);
    };
    reader.readAsText(file);
  };

  // Gemini Feature 3: Generate 3 Post Variants
  const handleGenerateVariants = async () => {
    if (!markdown.trim() || generatingVariants || revisingVariant) return;
    setGeneratingVariants(true);
    setVariantsError(null);
    setLastVariantsAction('generate');
    try {
      const currentShareUrl = publishedPost
        ? getShareableDocUrl(publishedPost.slug)
        : '{{SHARE_LINK}}';

      const res = await fetch('/api/ai/generate-post', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          markdown,
          title: docTitle,
          sourceType: sourceMode,
          sourceLabel,
          shareUrl: currentShareUrl,
          audience,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          typeof data?.error === 'string' && data.error
            ? data.error
            : 'Gemini is overloaded. Please try again in a few seconds.'
        );
      }
      const list = (data.variants || []) as PostVariant[];
      const modelUsed = typeof data.modelUsed === 'string' ? data.modelUsed : null;
      setVariants(list);
      setVariantsModelUsed(modelUsed);
      setSelectedVariantIdx(0);
      if (list[0]) {
        setPostText(list[0].unicodePost || list[0].fullPost);
        if (list[0].hashtags.length > 0) {
          setHashtagsText(list[0].hashtags.join(', '));
        }
      }
      docCacheRef.current[docCacheKey] = {
        ...docCacheRef.current[docCacheKey],
        variants: list,
        variantsModelUsed: modelUsed,
        selectedVariantIdx: 0,
        plannedSlides,
        slidesModelUsed,
        activeSlideIdx,
        reviewResult,
      };
    } catch (err) {
      // Keep last successful variants on screen
      setVariantsError(toFriendlyGeminiError(err));
    } finally {
      setGeneratingVariants(false);
    }
  };

  // Gemini Feature 3b: Revise selected variant with feedback
  const runReviseVariant = async () => {
    if (!activeVariant || !feedbackInput.trim() || revisingVariant || generatingVariants) return;
    setRevisingVariant(true);
    setVariantsError(null);
    setLastVariantsAction('revise');
    try {
      const currentShareUrl = publishedPost
        ? getShareableDocUrl(publishedPost.slug)
        : '{{SHARE_LINK}}';

      const res = await fetch('/api/ai/revise-post', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          variant: activeVariant,
          feedback: feedbackInput.trim(),
          markdown,
          shareUrl: currentShareUrl,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          typeof data?.error === 'string' && data.error
            ? data.error
            : 'Gemini is overloaded. Please try again in a few seconds.'
        );
      }

      const revised = data.variant as PostVariant;
      const modelUsed = typeof data.modelUsed === 'string' ? data.modelUsed : variantsModelUsed;
      const updatedVariants = variants.map((v, i) => (i === selectedVariantIdx ? revised : v));
      setVariants(updatedVariants);
      setVariantsModelUsed(modelUsed || null);
      setPostText(revised.unicodePost || revised.fullPost);
      setFeedbackInput('');
      docCacheRef.current[docCacheKey] = {
        ...docCacheRef.current[docCacheKey],
        variants: updatedVariants,
        variantsModelUsed: modelUsed || null,
        selectedVariantIdx,
        plannedSlides,
        slidesModelUsed,
        activeSlideIdx,
        reviewResult,
      };
    } catch (err) {
      // Keep last successful variants on screen
      setVariantsError(toFriendlyGeminiError(err));
    } finally {
      setRevisingVariant(false);
    }
  };

  const handleReviseVariant = async (e: React.FormEvent) => {
    e.preventDefault();
    await runReviseVariant();
  };

  // Gemini Feature 1: AI Slide Planner (preserves last successful plan on screen)
  const handlePlanSlides = async () => {
    if (!markdown.trim() || planningSlides) return;
    setPlanningSlides(true);
    setSlidePlanNotice(null);
    try {
      const shareUrl = publishedPost ? getShareableDocUrl(publishedPost.slug) : undefined;
      const res = await fetch('/api/ai/plan-slides', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ markdown, docTitle, shareUrl }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          typeof data?.error === 'string' && data.error
            ? data.error
            : 'Gemini is overloaded. Please try again in a few seconds.'
        );
      }
      const nextSlides = data.slides as PlannedSlide[];
      const modelUsed = typeof data.modelUsed === 'string' ? data.modelUsed : null;
      setPlannedSlides(nextSlides);
      setSlidesModelUsed(modelUsed);
      setActiveSlideIdx(0);
      docCacheRef.current[docCacheKey] = {
        ...docCacheRef.current[docCacheKey],
        variants,
        variantsModelUsed,
        selectedVariantIdx,
        plannedSlides: nextSlides,
        slidesModelUsed: modelUsed,
        activeSlideIdx: 0,
        reviewResult,
      };
    } catch (err) {
      // Keep last successful plannedSlides on screen instead of wiping it
      setSlidePlanNotice(toFriendlyGeminiError(err));
    } finally {
      setPlanningSlides(false);
    }
  };

  // Gemini Feature 5: Doc Quality Check
  const handleRunReview = async () => {
    if (!markdown.trim() || reviewing) return;
    setReviewing(true);
    setReviewError(null);
    setAppliedFixes({});
    try {
      const res = await fetch('/api/ai/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ docTitle, markdown }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          typeof data?.error === 'string' && data.error
            ? data.error
            : 'Gemini is overloaded. Please try again in a few seconds.'
        );
      }
      const result = data as DocReviewResult;
      setReviewResult(result);
      docCacheRef.current[docCacheKey] = {
        ...docCacheRef.current[docCacheKey],
        variants,
        variantsModelUsed,
        selectedVariantIdx,
        plannedSlides,
        slidesModelUsed,
        activeSlideIdx,
        reviewResult: result,
      };
    } catch (err) {
      setReviewError(toFriendlyGeminiError(err));
    } finally {
      setReviewing(false);
    }
  };

  const handleApplyFix = (issue: DocReviewIssue) => {
    let applied = false;
    if (issue.fixedTitle && issue.category === 'title') {
      setDocTitle(issue.fixedTitle);
      if (!/^#\s+/m.test(markdown.trim())) {
        setMarkdown(`# ${issue.fixedTitle}\n\n${markdown}`);
      }
      applied = true;
    } else if (issue.targetSnippet && issue.replacementSnippet && markdown.includes(issue.targetSnippet)) {
      setMarkdown((prev) => prev.replace(issue.targetSnippet!, issue.replacementSnippet!));
      applied = true;
    }

    if (applied) {
      setAppliedFixes((prev) => ({ ...prev, [issue.id]: true }));
    }
  };

  const handleDownloadPdf = () => {
    if (plannedSlides && plannedSlides.length > 0) {
      exportPlannedCarouselPdf({
        docTitle,
        authorName: 'Alex Chen',
        sourceLabel,
        plannedSlides,
      });
      return;
    }
    exportMarkdownCarouselPdf({
      docTitle,
      authorName: 'Alex Chen',
      sourceLabel,
      slides: fallbackSlides,
    });
  };

  const handlePublish = async () => {
    if (!markdown.trim() || publishing) return;
    setPublishing(true);
    setPublishError(null);
    try {
      const hashtags = hashtagsText
        .split(/[,\s]+/)
        .map((t) => t.replace(/^#/, '').trim())
        .filter(Boolean);

      const res = await fetch('/api/posts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          markdown,
          postText,
          docTitle,
          docDescription,
          sourceType: sourceMode,
          sourceUrl,
          sourceLabel,
          hashtags,
          plannedSlides: plannedSlides || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to publish document.');
      const created = data.post as MarkdownDocPost;
      const realShareUrl = getShareableDocUrl(created.slug);
      setPostText((prev) => prev.replace(/\{\{SHARE_LINK\}\}/g, realShareUrl));
      setVariants((prev) =>
        prev.map((v) => ({
          ...v,
          fullPost: v.fullPost.replace(/\{\{SHARE_LINK\}\}/g, realShareUrl),
          unicodePost: v.unicodePost.replace(/\{\{SHARE_LINK\}\}/g, realShareUrl),
        }))
      );
      setCopyWarning(null);
      setPublishedPost(created);
      onPublished(created);
    } catch (err) {
      setPublishError(err instanceof Error ? err.message : 'Failed to publish document.');
    } finally {
      setPublishing(false);
    }
  };

  const copyText = async (key: string, value: string) => {
    try {
      let textToCopy = value.replace(/\r\n/g, '\n');
      if (textToCopy.includes('{{SHARE_LINK}}')) {
        if (publishedPost) {
          const realUrl = getShareableDocUrl(publishedPost.slug);
          textToCopy = textToCopy.replace(/\{\{SHARE_LINK\}\}/g, realUrl);
          setPostText((prev) => prev.replace(/\{\{SHARE_LINK\}\}/g, realUrl));
          setVariants((prev) =>
            prev.map((v) => ({
              ...v,
              fullPost: v.fullPost.replace(/\{\{SHARE_LINK\}\}/g, realUrl),
              unicodePost: v.unicodePost.replace(/\{\{SHARE_LINK\}\}/g, realUrl),
            }))
          );
          setCopyWarning(null);
        } else {
          setCopyWarning('Publish first to get the real link');
        }
      } else {
        setCopyWarning(null);
      }

      await navigator.clipboard.writeText(textToCopy);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      // Ignore clipboard permission failure
    }
  };

  const publishedShareUrl = publishedPost ? getShareableDocUrl(publishedPost.slug) : '';
  const publishedIntentUrl = publishedPost
    ? buildLinkedInShareIntent(publishedPost.postText, publishedShareUrl)
    : '';
  const postInspectorUrl = publishedPost
    ? `https://www.linkedin.com/post-inspector/inspect/${encodeURIComponent(publishedShareUrl)}`
    : 'https://www.linkedin.com/post-inspector/';

  return (
    <div className="max-w-[1280px] mx-auto px-4 sm:px-6 py-6 space-y-6">
      {/* Product Goal + 3-Step Flow Header */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-semibold text-[#0A66C2]">
            Linkbud — Turn Markdown into LinkedIn posts, carousels and shareable pages.
          </p>
          <h1 className="font-display text-lg sm:text-xl font-bold tracking-tight text-slate-900">
            Markdown that stays readable on LinkedIn: a swipeable PDF in the feed, and a rendered page one click away.
          </h1>
          <p className="text-xs text-slate-500">
            Three real LinkedIn outputs from one Markdown source: (1) Carousel PDF, (2) Unicode-formatted post text, (3) a public /v/slug page with rich OpenGraph cover.
          </p>
        </div>

        <div className="flex items-center gap-3 text-xs font-medium text-slate-600 shrink-0">
          <span>01. Import</span>
          <span aria-hidden="true" className="text-slate-300">&rarr;</span>
          <span>02. Gemini Studio</span>
          <span aria-hidden="true" className="text-slate-300">&rarr;</span>
          <span className="text-[#0A66C2] font-semibold">03. Publish</span>
        </div>
      </section>

      {/* Published Confirmation Banner */}
      {publishedPost && (
        <section className="bg-white border border-emerald-300 rounded-xl p-5 flex flex-col xl:flex-row xl:items-center justify-between gap-5">
          <div className="flex flex-col sm:flex-row sm:items-center gap-4 min-w-0">
            {publishedPost.ogImageUrl && (
              <img
                src={publishedPost.ogImageUrl}
                alt={`OpenGraph cover for ${publishedPost.docTitle}`}
                referrerPolicy="no-referrer"
                className="w-40 h-[84px] object-cover rounded-lg border border-slate-200 shrink-0"
              />
            )}
            <div className="space-y-1 min-w-0">
              <p className="text-xs font-semibold text-emerald-700">
                Published with Per-Document 1200×630 OpenGraph Cover
              </p>
              <h2 className="font-display text-base font-bold text-slate-900 truncate">
                {publishedPost.docTitle}
              </h2>
              <p className="font-mono text-xs text-slate-600 truncate">{publishedShareUrl}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => copyText('url', publishedShareUrl)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200/70 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              {copiedKey === 'url' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedKey === 'url' ? 'Link Copied' : 'Copy Link'}</span>
            </button>

            <button
              type="button"
              onClick={handleDownloadPdf}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200/70 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download PDF</span>
            </button>

            <button
              type="button"
              onClick={() => onOpenStandalone(publishedPost.slug)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              <LinkIcon className="w-3.5 h-3.5" />
              <span>Open Page</span>
            </button>

            <a
              href={postInspectorUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
            >
              <span>Test on LinkedIn</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>

            <a
              href={publishedIntentUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#0A66C2] hover:bg-[#004182] rounded-lg transition-colors whitespace-nowrap"
            >
              <span>Share on LinkedIn</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
        </section>
      )}

      {/* Main 3-Step Split Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* LEFT COLUMN: Step 1 (Import) + Step 3 (Publish) */}
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5">
          <div>
            <p className="text-xs font-semibold text-[#0A66C2]">01. Import Markdown</p>
            <h2 className="font-display text-base font-bold text-slate-900 mt-0.5">
              Source Document
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {(
              [
                { id: 'github', label: 'GitHub', Icon: GitBranch },
                { id: 'gitlab', label: 'GitLab', Icon: GitBranch },
                { id: 'url', label: 'URL', Icon: Globe },
                { id: 'upload', label: 'Upload', Icon: FileUp },
                { id: 'compose', label: 'Write', Icon: FileCode2 },
              ] as const
            ).map(({ id, label, Icon }) => {
              const active = sourceMode === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setSourceMode(id);
                    setFetchError(null);
                  }}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>

          {(sourceMode === 'github' || sourceMode === 'gitlab' || sourceMode === 'url') && (
            <div className="space-y-2">
              <div className="flex gap-2">
                <input
                  type="url"
                  value={importUrl}
                  onChange={(e) => setImportUrl(e.target.value)}
                  placeholder={
                    sourceMode === 'github'
                      ? 'https://github.com/owner/repo/blob/main/README.md'
                      : sourceMode === 'gitlab'
                        ? 'https://gitlab.com/group/project/-/blob/main/README.md'
                        : 'https://example.com/guide.md'
                  }
                  className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-xs font-mono text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[#0A66C2]"
                />
                <button
                  type="button"
                  onClick={() => handleImportFromUrl()}
                  disabled={fetchingUrl}
                  className="px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                >
                  {fetchingUrl ? 'Fetching...' : 'Import'}
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                <span>Samples:</span>
                <button
                  type="button"
                  onClick={() => {
                    const sample = 'https://github.com/vitejs/vite/blob/main/README.md';
                    setImportUrl(sample);
                    handleImportFromUrl(sample);
                  }}
                  className="text-[#0A66C2] hover:underline cursor-pointer"
                >
                  Vite README (GitHub)
                </button>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() => {
                    const sample = 'https://gitlab.com/gitlab-org/cli/-/blob/main/README.md';
                    setImportUrl(sample);
                    handleImportFromUrl(sample);
                  }}
                  className="text-[#0A66C2] hover:underline cursor-pointer"
                >
                  GitLab CLI README (GitLab)
                </button>
              </div>
            </div>
          )}

          {sourceMode === 'upload' && (
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                handleFileUpload(e.dataTransfer.files?.[0]);
              }}
              className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-4 text-center"
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".md,.markdown,.txt,text/markdown,text/plain"
                onChange={(e) => handleFileUpload(e.target.files?.[0])}
                className="hidden"
              />
              <p className="text-xs text-slate-600">
                Drop a <span className="font-mono">.md</span> file or browse from disk.
              </p>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="mt-2.5 px-3.5 py-1.5 text-xs font-semibold text-[#0A66C2] bg-white border border-slate-200 hover:bg-slate-50 rounded-md cursor-pointer"
              >
                Choose File
              </button>
            </div>
          )}

          {fetchError && (
            <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
              {fetchError}
            </p>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Document Title</label>
              <input
                type="text"
                value={docTitle}
                onChange={(e) => setDocTitle(e.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-[#0A66C2]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Source Label</label>
              <input
                type="text"
                value={sourceLabel}
                onChange={(e) => setSourceLabel(e.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs font-mono text-slate-700 focus:outline-none focus:border-[#0A66C2]"
              />
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-medium text-slate-700">Markdown Content</label>
              <span className="text-[11px] text-slate-400 tabular-nums">
                {markdown.length.toLocaleString()} chars · {estimateReadingMinutes(markdown)} min read
              </span>
            </div>
            <textarea
              rows={8}
              value={markdown}
              onChange={(e) => setMarkdown(e.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-slate-50/50 px-3 py-2.5 text-xs font-mono leading-relaxed text-slate-900 focus:outline-none focus:border-[#0A66C2]"
            />
          </div>

          {/* Step 3: Publish Box */}
          <div className="pt-4 border-t border-slate-200 space-y-3">
            <div>
              <p className="text-xs font-semibold text-[#0A66C2]">03. Publish Outputs</p>
              <h2 className="font-display text-base font-bold text-slate-900 mt-0.5">
                LinkedIn Post Copy &amp; Share Link
              </h2>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-medium text-slate-700">Post Text (Unicode-ready)</label>
                <button
                  type="button"
                  onClick={() => copyText('postText', unicodeDraft)}
                  className="text-xs font-medium text-[#0A66C2] hover:underline cursor-pointer"
                >
                  {copiedKey === 'postText' ? 'Copied Unicode text' : 'Copy Unicode text'}
                </button>
              </div>
              <textarea
                rows={5}
                value={postText}
                onChange={(e) => setPostText(e.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs leading-relaxed text-slate-900 focus:outline-none focus:border-[#0A66C2]"
              />
              {copyWarning && (
                <p className="mt-1.5 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                  {copyWarning}
                </p>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Hashtags</label>
              <input
                type="text"
                value={hashtagsText}
                onChange={(e) => setHashtagsText(e.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-[#0A66C2]"
              />
            </div>

            {publishError && (
              <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                {publishError}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <button
                type="button"
                onClick={handleDownloadPdf}
                disabled={!markdown.trim()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200/70 rounded-lg transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download Carousel PDF</span>
              </button>

              <button
                type="button"
                onClick={handlePublish}
                disabled={publishing || !markdown.trim()}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#0A66C2] hover:bg-[#004182] rounded-lg transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{publishing ? 'Publishing & Creating OG...' : 'Publish & Mint /v/ Link'}</span>
              </button>
            </div>

            {persistenceNote && (
              <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                {persistenceNote}
              </p>
            )}
          </div>
        </section>

        {/* RIGHT COLUMN: Step 2 (Gemini Studio: Post Variants, AI Slide Planner, Quality Review) */}
        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200">
            <div>
              <p className="text-xs font-semibold text-[#0A66C2]">02. Gemini Studio</p>
              <h2 className="font-display text-base font-bold text-slate-900 mt-0.5">
                AI Post Variants, Slide Planner &amp; Pre-Publish Review
              </h2>
            </div>

            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {(
                [
                  { id: 'variants', label: 'Post Variants', Icon: Sparkles },
                  { id: 'slides', label: 'AI Slide Planner', Icon: Layers },
                  { id: 'review', label: 'Quality Review', Icon: ShieldCheck },
                ] as const
              ).map(({ id, label, Icon }) => {
                const active = studioTab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setStudioTab(id)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* TAB 1: LINKEDIN POST WRITER WITH 3 VARIANTS + FEEDBACK */}
          {studioTab === 'variants' && (
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-end gap-3">
                <div className="flex-1">
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Target Audience
                  </label>
                  <input
                    type="text"
                    value={audience}
                    onChange={(e) => setAudience(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-[#0A66C2]"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleGenerateVariants}
                  disabled={generatingVariants || !markdown.trim()}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#0A66C2] hover:bg-[#004182] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>
                    {generatingVariants ? 'Generating 3 Variants...' : 'Generate 3 Post Variants'}
                  </span>
                </button>
              </div>

              {(generatingVariants || revisingVariant) && variantsBusy && (
                <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  Gemini is busy right now. Trying a backup model...
                </p>
              )}

              {variantsError && (
                <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2 flex items-center justify-between gap-2">
                  <span>{variantsError}</span>
                  <button
                    type="button"
                    disabled={generatingVariants || revisingVariant}
                    onClick={() =>
                      lastVariantsAction === 'revise' ? runReviseVariant() : handleGenerateVariants()
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-red-800 bg-white border border-red-200 hover:bg-red-100 rounded-md shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Retry</span>
                  </button>
                </div>
              )}

              {generatingVariants && variants.length === 0 ? (
                <div className="space-y-3 animate-pulse pt-2">
                  <div className="h-8 bg-slate-100 rounded-lg w-1/2" />
                  <div className="h-44 bg-slate-100 rounded-xl" />
                </div>
              ) : variants.length === 0 ? (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-6 text-center space-y-2">
                  <p className="text-sm font-medium text-slate-800">
                    Generate Technical, Storytelling, and Concise LinkedIn variants in one Gemini call.
                  </p>
                  <p className="text-xs text-slate-500">
                    Each variant embeds your share link and formats output via the Unicode formatter.
                  </p>
                </div>
              ) : (
                <div className="space-y-4">
                  {/* Variant Switcher */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                      {variants.map((v, idx) => (
                        <button
                          key={v.style}
                          type="button"
                          onClick={() => {
                            setSelectedVariantIdx(idx);
                            setPostText(v.unicodePost || v.fullPost);
                            if (v.hashtags.length > 0) {
                              setHashtagsText(v.hashtags.join(', '));
                            }
                          }}
                          className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                            selectedVariantIdx === idx
                              ? 'bg-white text-slate-900 shadow-sm'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {v.style}
                        </button>
                      ))}
                    </div>

                    {activeVariant && (
                      <button
                        type="button"
                        onClick={() => copyText('variantUnicode', activeVariant.unicodePost)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200/70 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                      >
                        {copiedKey === 'variantUnicode' ? (
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        <span>
                          {copiedKey === 'variantUnicode' ? 'Copied Unicode' : 'Copy Unicode Post'}
                        </span>
                      </button>
                    )}
                  </div>

                  {activeVariant && (
                    <div className="space-y-3">
                      {copyWarning && (
                        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                          {copyWarning}
                        </p>
                      )}
                      <pre className="whitespace-pre-wrap font-sans text-sm leading-relaxed text-slate-800 bg-[#FAF9F7] border border-slate-200 rounded-xl p-4 max-h-[300px] overflow-y-auto">
                        {activeVariant.unicodePost}
                      </pre>

                      {activeVariant.takeaways.length > 0 && (
                        <div className="text-xs text-slate-600 space-y-1">
                          <span className="font-semibold text-slate-800">Key takeaways: </span>
                          <span>{activeVariant.takeaways.join(' · ')}</span>
                        </div>
                      )}

                      {variantsModelUsed && (
                        <p className="text-[11px] text-slate-500">
                          Generated with {variantsModelUsed}
                        </p>
                      )}

                      {/* Regenerate with Feedback */}
                      <form onSubmit={handleReviseVariant} className="flex flex-col sm:flex-row gap-2 pt-2 border-t border-slate-100">
                        <input
                          type="text"
                          value={feedbackInput}
                          onChange={(e) => setFeedbackInput(e.target.value)}
                          placeholder='Regenerate with feedback (e.g., "make it shorter" or "lead with the SQL lock bug")'
                          className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[#0A66C2]"
                        />
                        <button
                          type="submit"
                          disabled={revisingVariant || !feedbackInput.trim()}
                          className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                        >
                          <Wand2 className="w-3.5 h-3.5" />
                          <span>{revisingVariant ? 'Revising...' : 'Regenerate with feedback'}</span>
                        </button>
                      </form>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* TAB 2: AI SLIDE PLANNER */}
          {studioTab === 'slides' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-slate-600">
                  Gemini structures 6–10 slides (Hook, bullets, verbatim code/tables, CTA) for your 4:5 LinkedIn Carousel PDF.
                </p>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handlePlanSlides}
                    disabled={planningSlides || !markdown.trim()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#0A66C2] hover:bg-[#004182] rounded-lg transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>{planningSlides ? 'Planning Slides...' : 'Plan Slides with Gemini'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleDownloadPdf}
                    disabled={!markdown.trim()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200/70 rounded-lg transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>PDF ({totalSlideCount} slides)</span>
                  </button>
                </div>
              </div>

              {planningSlides && slidesBusy && (
                <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  Gemini is busy right now. Trying a backup model...
                </p>
              )}

              {slidePlanNotice && (
                <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2 flex items-center justify-between gap-2">
                  <span>{slidePlanNotice}</span>
                  <button
                    type="button"
                    disabled={planningSlides}
                    onClick={handlePlanSlides}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-red-800 bg-white border border-red-200 hover:bg-red-100 rounded-md shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Retry</span>
                  </button>
                </div>
              )}

              {/* 4:5 Slide Deck Viewport */}
              <div className="rounded-xl border border-slate-200 bg-[#FAF9F7] p-4 sm:p-5">
                {planningSlides && !currentPlannedSlide ? (
                  <div className="max-w-[430px] mx-auto h-[430px] bg-white border border-slate-200 rounded-lg p-6 animate-pulse space-y-4">
                    <div className="h-4 bg-slate-200 rounded w-1/3" />
                    <div className="h-7 bg-slate-200 rounded w-4/5" />
                    <div className="h-32 bg-slate-100 rounded w-full" />
                  </div>
                ) : currentPlannedSlide ? (
                  <div
                    className={`max-w-[430px] mx-auto rounded-lg overflow-hidden border shadow-sm ${
                      currentPlannedSlide.kind === 'hook'
                        ? 'bg-slate-900 border-slate-800 text-white'
                        : 'bg-white border-slate-200 text-slate-900'
                    }`}
                  >
                    <div className="h-1.5 bg-[#0A66C2]" />
                    <div
                      className={`px-5 py-3 border-b flex items-center justify-between text-[11px] ${
                        currentPlannedSlide.kind === 'hook'
                          ? 'border-slate-800 text-slate-400'
                          : 'border-slate-100 text-slate-500'
                      }`}
                    >
                      <span className="truncate max-w-[240px]">
                        {currentPlannedSlide.kind.toUpperCase()} · {docTitle}
                      </span>
                      <span className="tabular-nums font-medium">
                        {safeSlideIdx + 1} / {plannedSlides!.length}
                      </span>
                    </div>

                    <div className="p-6 min-h-[360px] max-h-[440px] overflow-y-auto space-y-4">
                      <h3 className="font-display text-xl font-bold leading-snug">
                        {currentPlannedSlide.title}
                      </h3>

                      {currentPlannedSlide.bullets.length > 0 && (
                        <ul
                          className={`list-disc pl-5 space-y-2 text-sm leading-relaxed ${
                            currentPlannedSlide.kind === 'hook' ? 'text-slate-300' : 'text-slate-700'
                          }`}
                        >
                          {currentPlannedSlide.bullets.map((b, i) => (
                            <li key={i}>{b}</li>
                          ))}
                        </ul>
                      )}

                      {currentPlannedSlide.codeOrTable && (
                        <MarkdownRenderer
                          markdown={currentPlannedSlide.codeOrTable}
                          compact
                          darkSurface={currentPlannedSlide.kind === 'hook'}
                        />
                      )}

                      {currentPlannedSlide.speakerHook && (
                        <p
                          className={`rounded-lg px-3.5 py-2.5 text-xs font-medium ${
                            currentPlannedSlide.kind === 'hook'
                              ? 'bg-slate-800 text-blue-300'
                              : 'bg-slate-50 border border-slate-200 text-[#0A66C2]'
                          }`}
                        >
                          {currentPlannedSlide.speakerHook}
                        </p>
                      )}
                    </div>

                    <div
                      className={`px-5 py-3 border-t flex items-center justify-between text-[11px] ${
                        currentPlannedSlide.kind === 'hook'
                          ? 'border-slate-800 text-slate-400'
                          : 'border-slate-100 text-slate-400'
                      }`}
                    >
                      <span>Alex Chen · {sourceLabel} · Linkbud</span>
                      <span>{currentPlannedSlide.kind === 'cta' ? 'Read full doc ->' : 'Swipe ->'}</span>
                    </div>
                  </div>
                ) : (
                  <div className="max-w-[430px] mx-auto bg-white border border-slate-200 rounded-lg overflow-hidden shadow-sm">
                    <div className="h-1.5 bg-[#0A66C2]" />
                    <div className="px-5 py-3 border-b border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
                      <span className="truncate max-w-[260px]">{docTitle}</span>
                      <span className="tabular-nums font-medium">
                        {currentFallbackSlide.slideNumber} / {currentFallbackSlide.totalSlides}
                      </span>
                    </div>
                    <div className="p-6 min-h-[360px] max-h-[440px] overflow-y-auto">
                      <MarkdownRenderer markdown={currentFallbackSlide.markdown || '*Empty*'} compact />
                    </div>
                    <div className="px-5 py-3 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-400">
                      <span className="truncate">Fallback splitter · Click &ldquo;Plan Slides with Gemini&rdquo; above</span>
                      <span>Swipe &rarr;</span>
                    </div>
                  </div>
                )}

                <div className="mt-4 flex items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => setActiveSlideIdx((i) => Math.max(0, i - 1))}
                    disabled={safeSlideIdx === 0}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    <span>Prev</span>
                  </button>
                  <span className="text-xs text-slate-600 tabular-nums">
                    Slide {safeSlideIdx + 1} of {totalSlideCount}
                  </span>
                  <button
                    type="button"
                    onClick={() => setActiveSlideIdx((i) => Math.min(totalSlideCount - 1, i + 1))}
                    disabled={safeSlideIdx >= totalSlideCount - 1}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                  >
                    <span>Next</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>

                {plannedSlides && slidesModelUsed && (
                  <p className="mt-2 text-center text-[11px] text-slate-500">
                    Generated with {slidesModelUsed}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* TAB 3: DOC QUALITY CHECK BEFORE PUBLISH */}
          {studioTab === 'review' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-slate-600">
                  Checks for broken links, missing title, oversized code blocks that clip on slides, and unclear openings.
                </p>
                <button
                  type="button"
                  onClick={handleRunReview}
                  disabled={reviewing || !markdown.trim()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#0A66C2] hover:bg-[#004182] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>{reviewing ? 'Reviewing Doc...' : 'Run Quality Check'}</span>
                </button>
              </div>

              {reviewing && reviewBusy && (
                <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  Gemini is busy right now. Trying a backup model...
                </p>
              )}

              {reviewError && (
                <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2 flex items-center justify-between gap-2">
                  <span>{reviewError}</span>
                  <button
                    type="button"
                    disabled={reviewing}
                    onClick={handleRunReview}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-red-800 bg-white border border-red-200 hover:bg-red-100 rounded-md shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Retry</span>
                  </button>
                </div>
              )}

              {reviewing ? (
                <div className="space-y-2.5 animate-pulse">
                  <div className="h-12 bg-slate-100 rounded-lg" />
                  <div className="h-20 bg-slate-100 rounded-lg" />
                </div>
              ) : !reviewResult ? (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-6 text-center space-y-2">
                  <p className="text-sm font-medium text-slate-800">
                    Verify your Markdown before generating a Carousel PDF or sharing on LinkedIn.
                  </p>
                  <p className="text-xs text-slate-500">
                    Safe title and opening fixes can be applied in one click.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  <div
                    className={`rounded-lg border px-4 py-3 flex items-start gap-2.5 text-xs ${
                      reviewResult.status === 'ready'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                        : 'bg-amber-50 border-amber-200 text-amber-900'
                    }`}
                  >
                    {reviewResult.status === 'ready' ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                    ) : (
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    )}
                    <div>
                      <p className="font-semibold">
                        {reviewResult.status === 'ready' ? 'Ready to publish' : 'Review suggestions found'}
                      </p>
                      <p className="mt-0.5 leading-relaxed">{reviewResult.summary}</p>
                    </div>
                  </div>

                  {reviewResult.issues.length > 0 && (
                    <div className="divide-y divide-slate-200 border border-slate-200 rounded-xl bg-white">
                      {reviewResult.issues.map((issue) => {
                        const isApplied = Boolean(appliedFixes[issue.id]);
                        const canApply =
                          issue.canAutoFix &&
                          !isApplied &&
                          ((issue.category === 'title' && Boolean(issue.fixedTitle)) ||
                            (Boolean(issue.targetSnippet) &&
                              Boolean(issue.replacementSnippet) &&
                              markdown.includes(issue.targetSnippet!)));

                        return (
                          <div key={issue.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                            <div className="space-y-1">
                              <div className="text-xs text-slate-500 flex items-center gap-2">
                                <span className="font-semibold text-slate-700 capitalize">
                                  {issue.category.replace('_', ' ')}
                                </span>
                                <span aria-hidden="true">·</span>
                                <span className={issue.severity === 'warning' ? 'text-amber-700 font-medium' : 'text-slate-500'}>
                                  {issue.severity}
                                </span>
                              </div>
                              <p className="text-sm text-slate-800">{issue.message}</p>
                            </div>

                            {canApply && (
                              <button
                                type="button"
                                onClick={() => handleApplyFix(issue)}
                                className="px-3 py-1.5 text-xs font-semibold text-[#0A66C2] bg-[#0A66C2]/10 hover:bg-[#0A66C2]/15 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                              >
                                {issue.fixLabel || 'Apply suggestion'}
                              </button>
                            )}

                            {isApplied && (
                              <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 shrink-0">
                                <Check className="w-3.5 h-3.5" />
                                <span>Applied</span>
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {reviewResult.modelUsed && (
                    <p className="text-[11px] text-slate-500">
                      Generated with {reviewResult.modelUsed}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
