import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Copy,
  Download,
  ExternalLink,
  MessageSquare,
  Moon,
  RotateCcw,
  Send,
  Sparkles,
  Sun,
} from 'lucide-react';
import type { MarkdownDocPost } from '../types';
import {
  buildLinkedInShareIntent,
  estimateReadingMinutes,
  extractMarkdownOutline,
  formatRelativeTime,
  getShareableDocUrl,
  isSafeHttpUrl,
  sourceTypeLabel,
} from '../utils/format';
import { splitMarkdownIntoSlides } from '../utils/linkedinFormatter';
import { exportMarkdownCarouselPdf, exportPlannedCarouselPdf } from '../utils/carouselPdf';
import { MarkdownRenderer } from './MarkdownRenderer';

interface StandaloneViewerProps {
  slug: string;
  initialDoc?: MarkdownDocPost;
  onBackHome: () => void;
}

interface ChatTurn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  modelUsed?: string;
}

function toFriendlyAskError(raw: unknown): string {
  const msg = raw instanceof Error ? raw.message : typeof raw === 'string' ? raw : '';
  const trimmed = msg.trim();
  if (
    !trimmed ||
    trimmed.startsWith('{') ||
    trimmed.includes('"error"') ||
    /\b(500|502|503|504|overloaded|unavailable|timed out|timeout|failed to fetch)\b/i.test(trimmed)
  ) {
    return 'Gemini is overloaded. Please try again in a few seconds.';
  }
  return trimmed;
}

export const StandaloneViewer: React.FC<StandaloneViewerProps> = ({
  slug,
  initialDoc,
  onBackHome,
}) => {
  const [doc, setDoc] = useState<MarkdownDocPost | null>(initialDoc || null);
  const [loading, setLoading] = useState(!initialDoc);
  const [error, setError] = useState<string | null>(null);
  const [darkReader, setDarkReader] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  // "Explain This Doc" Reader Assistant state
  const [suggestedQuestions, setSuggestedQuestions] = useState<string[]>(
    initialDoc?.suggestedQuestions || []
  );
  const [loadingQuestions, setLoadingQuestions] = useState(false);
  const [chatTurns, setChatTurns] = useState<ChatTurn[]>([]);
  const [questionInput, setQuestionInput] = useState('');
  const [asking, setAsking] = useState(false);
  const [askingBusy, setAskingBusy] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [lastFailedQuestion, setLastFailedQuestion] = useState<string | null>(null);

  useEffect(() => {
    if (initialDoc && initialDoc.slug === slug) {
      setDoc(initialDoc);
      setSuggestedQuestions(initialDoc.suggestedQuestions || []);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    fetch(`/api/docs/${encodeURIComponent(slug)}`)
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Document not found');
        if (!cancelled) {
          setDoc(data.doc);
          setSuggestedQuestions(data.doc.suggestedQuestions || []);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to load Markdown document.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [slug, initialDoc]);

  useEffect(() => {
    if (!doc || suggestedQuestions.length > 0) return;
    let cancelled = false;
    setLoadingQuestions(true);
    fetch('/api/ai/doc-questions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug: doc.slug }),
    })
      .then(async (res) => {
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled && Array.isArray(data.questions)) {
          setSuggestedQuestions(data.questions);
        }
      })
      .catch(() => {
        // Non-blocking: reader can still type custom questions
      })
      .finally(() => {
        if (!cancelled) setLoadingQuestions(false);
      });

    return () => {
      cancelled = true;
    };
  }, [doc, suggestedQuestions.length]);

  useEffect(() => {
    if (!asking) {
      setAskingBusy(false);
      return;
    }
    const timer = setTimeout(() => setAskingBusy(true), 3500);
    return () => clearTimeout(timer);
  }, [asking]);

  const handleAskQuestion = async (rawQuestion?: string, isRetry = false) => {
    if (!doc || asking) return;
    const question = (rawQuestion ?? questionInput).trim();
    if (!question) return;

    setAsking(true);
    setAskError(null);
    setLastFailedQuestion(null);
    if (!rawQuestion && !isRetry) setQuestionInput('');

    if (!isRetry) {
      setChatTurns((prev) => [
        ...prev,
        { id: `u-${Date.now()}`, role: 'user', text: question },
      ]);
    }

    try {
      const res = await fetch('/api/ai/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug: doc.slug, question }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          typeof data?.error === 'string' && data.error
            ? data.error
            : 'Gemini is overloaded. Please try again in a few seconds.'
        );
      }
      setChatTurns((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: data.answer,
          modelUsed: typeof data.modelUsed === 'string' ? data.modelUsed : undefined,
        },
      ]);
    } catch (err) {
      setAskError(toFriendlyAskError(err));
      setLastFailedQuestion(question);
    } finally {
      setAsking(false);
    }
  };

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(getShareableDocUrl(slug));
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  if (loading) {
    return (
      <div className="max-w-[960px] mx-auto px-4 sm:px-6 py-12">
        <div className="bg-white border border-slate-200 rounded-xl p-8 animate-pulse space-y-4">
          <div className="h-6 bg-slate-200 rounded w-2/3" />
          <div className="h-4 bg-slate-200 rounded w-1/3" />
          <div className="h-40 bg-slate-100 rounded w-full mt-6" />
        </div>
      </div>
    );
  }

  if (error || !doc) {
    return (
      <div className="max-w-[760px] mx-auto px-4 sm:px-6 py-16">
        <div className="bg-white border border-slate-200 rounded-xl p-8 text-center">
          <h1 className="font-display text-xl font-bold text-slate-900">Document Not Found</h1>
          <p className="mt-2 text-sm text-slate-600">
            {error || 'This rendered Markdown link may have expired or does not exist.'}
          </p>
          <button
            type="button"
            onClick={onBackHome}
            className="mt-6 inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-[#0A66C2] rounded-lg hover:bg-[#004182] transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Studio</span>
          </button>
        </div>
      </div>
    );
  }

  const outline = extractMarkdownOutline(doc.markdown);
  const readMins = estimateReadingMinutes(doc.markdown);
  const shareUrl = getShareableDocUrl(doc.slug);
  const linkedInIntent = buildLinkedInShareIntent(doc.postText, shareUrl);
  const postInspectorUrl = `https://www.linkedin.com/post-inspector/inspect/${encodeURIComponent(shareUrl)}`;

  const handleDownloadPdf = () => {
    if (doc.plannedSlides && doc.plannedSlides.length > 0) {
      exportPlannedCarouselPdf({
        docTitle: doc.docTitle,
        authorName: doc.author.name,
        sourceLabel: doc.sourceLabel,
        plannedSlides: doc.plannedSlides,
      });
      return;
    }
    const slides = splitMarkdownIntoSlides(doc.markdown, doc.docTitle);
    exportMarkdownCarouselPdf({
      docTitle: doc.docTitle,
      authorName: doc.author.name,
      sourceLabel: doc.sourceLabel,
      slides,
    });
  };

  return (
    <div className={darkReader ? 'min-h-screen bg-slate-950 text-slate-100' : 'min-h-screen bg-[#F4F2EE] text-slate-900'}>
      {/* Reader Action Bar */}
      <div
        className={`border-b no-print ${
          darkReader ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
        }`}
      >
        <div className="max-w-[1280px] mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={onBackHome}
            className={`inline-flex items-center gap-2 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              darkReader ? 'text-slate-300 hover:text-white' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Studio</span>
          </button>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setDarkReader((prev) => !prev)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                darkReader
                  ? 'border-slate-700 text-slate-200 hover:bg-slate-800'
                  : 'border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              {darkReader ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              <span>{darkReader ? 'Light Reader' : 'Dark Reader'}</span>
            </button>

            <button
              type="button"
              onClick={handleDownloadPdf}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                darkReader
                  ? 'border-slate-700 text-slate-200 hover:bg-slate-800'
                  : 'border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Download className="w-3.5 h-3.5" />
              <span>Carousel PDF</span>
            </button>

            <button
              type="button"
              onClick={handleCopyUrl}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                darkReader
                  ? 'border-slate-700 text-slate-200 hover:bg-slate-800'
                  : 'border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              {copiedLink ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedLink ? 'Copied URL' : 'Copy Share Link'}</span>
            </button>

            <a
              href={postInspectorUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                darkReader
                  ? 'border-slate-700 text-slate-200 hover:bg-slate-800'
                  : 'border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <span>Test on LinkedIn</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>

            <a
              href={linkedInIntent}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-[#0A66C2] hover:bg-[#004182] rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <span>Share on LinkedIn</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>
      </div>

      {/* Main 3-Column Standalone Document + Explain This Doc Layout */}
      <div className="max-w-[1280px] mx-auto px-4 sm:px-6 py-8 grid grid-cols-1 lg:grid-cols-[240px_minmax(0,1fr)_320px] gap-6 items-start">
        {/* Left Outline & Author Sidebar */}
        <aside className="space-y-5 lg:sticky lg:top-20 no-print">
          <div
            className={`rounded-xl border p-5 ${
              darkReader ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
            }`}
          >
            <div className="flex items-center gap-3">
              <img
                src={doc.author.avatarUrl}
                alt={doc.author.name}
                referrerPolicy="no-referrer"
                className="w-11 h-11 rounded-full object-cover border border-slate-200 shrink-0"
              />
              <div className="min-w-0">
                <p className="font-display text-sm font-semibold truncate">{doc.author.name}</p>
                <p className={`text-xs truncate ${darkReader ? 'text-slate-400' : 'text-slate-500'}`}>
                  {doc.author.company}
                </p>
              </div>
            </div>
            <p className={`mt-3 text-xs leading-relaxed ${darkReader ? 'text-slate-300' : 'text-slate-600'}`}>
              {doc.author.headline}
            </p>
            <div className={`mt-3 pt-3 border-t text-xs flex flex-wrap gap-2 ${darkReader ? 'border-slate-800 text-slate-400' : 'border-slate-100 text-slate-500'}`}>
              <span>{sourceTypeLabel(doc.sourceType)}</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">{readMins} min read</span>
              <span aria-hidden="true">·</span>
              <span>{formatRelativeTime(doc.createdAt)}</span>
            </div>
            {doc.sourceUrl && isSafeHttpUrl(doc.sourceUrl) && (
              <a
                href={doc.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-[#0A66C2] hover:underline"
              >
                <span>View original file</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>

          {outline.length > 0 && (
            <div
              className={`rounded-xl border p-5 ${
                darkReader ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
              }`}
            >
              <h2 className={`font-display text-xs font-semibold uppercase tracking-wider mb-3 ${darkReader ? 'text-slate-400' : 'text-slate-500'}`}>
                Contents
              </h2>
              <nav className="space-y-1.5">
                {outline.map((item, idx) => (
                  <a
                    key={`${item.id}-${idx}`}
                    href={`#${item.id}`}
                    className={`block text-xs leading-snug hover:text-[#0A66C2] transition-colors ${
                      item.level === 1
                        ? 'font-semibold'
                        : item.level === 2
                          ? 'pl-3 font-medium'
                          : 'pl-6'
                    } ${darkReader ? 'text-slate-300' : 'text-slate-600'}`}
                  >
                    {item.text}
                  </a>
                ))}
              </nav>
            </div>
          )}
        </aside>

        {/* Center Rendered Document Canvas */}
        <main
          className={`rounded-xl border p-6 sm:p-9 print-full ${
            darkReader ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
          }`}
        >
          <div className={`pb-5 mb-6 border-b ${darkReader ? 'border-slate-800' : 'border-slate-200'}`}>
            <div className={`text-xs flex flex-wrap items-center gap-2 mb-2 ${darkReader ? 'text-slate-400' : 'text-slate-500'}`}>
              <span>Linkbud Reader</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono">{doc.sourceLabel}</span>
            </div>

            {doc.ogKeywords && doc.ogKeywords.length > 0 && (
              <div className={`text-xs mb-3 ${darkReader ? 'text-slate-400' : 'text-slate-500'}`}>
                {doc.ogKeywords.join(' · ')}
              </div>
            )}

            {doc.postText && (
              <p className={`text-sm leading-relaxed whitespace-pre-line ${darkReader ? 'text-slate-300' : 'text-slate-600'}`}>
                {doc.postText}
              </p>
            )}
          </div>

          <MarkdownRenderer markdown={doc.markdown} darkSurface={darkReader} />
        </main>

        {/* Right Column: "Explain This Doc" Reader Assistant */}
        <aside className="lg:sticky lg:top-20 no-print">
          <div
            className={`rounded-xl border p-5 space-y-4 ${
              darkReader ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
            }`}
          >
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200/70">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-[#0A66C2]" />
                <h2 className="font-display text-sm font-bold">Explain This Doc</h2>
              </div>
              <span className={`text-[11px] ${darkReader ? 'text-slate-400' : 'text-slate-500'}`}>
                Gemini Q&amp;A
              </span>
            </div>

            <p className={`text-xs leading-relaxed ${darkReader ? 'text-slate-300' : 'text-slate-600'}`}>
              Ask anything about this document. Answers stay strictly grounded in the text.
            </p>

            {/* Suggested Question Chips */}
            <div className="space-y-2">
              <p className={`text-[11px] font-semibold ${darkReader ? 'text-slate-400' : 'text-slate-500'}`}>
                Suggested questions
              </p>
              {loadingQuestions ? (
                <div className="space-y-1.5 animate-pulse">
                  <div className="h-7 bg-slate-200/60 rounded-lg" />
                  <div className="h-7 bg-slate-200/60 rounded-lg" />
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {suggestedQuestions.map((q, idx) => (
                    <button
                      key={idx}
                      type="button"
                      disabled={asking}
                      onClick={() => handleAskQuestion(q)}
                      className={`text-left text-xs px-3 py-2 rounded-lg border transition-colors cursor-pointer disabled:opacity-50 ${
                        darkReader
                          ? 'border-slate-700 bg-slate-800/70 hover:bg-slate-800 text-slate-200'
                          : 'border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700'
                      }`}
                    >
                      {q}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Conversation History */}
            {chatTurns.length > 0 && (
              <div className="space-y-2.5 max-h-[280px] overflow-y-auto pt-2 border-t border-slate-200/60">
                {chatTurns.map((turn) => (
                  <div
                    key={turn.id}
                    className={`rounded-lg px-3 py-2 text-xs leading-relaxed ${
                      turn.role === 'user'
                        ? 'bg-[#0A66C2] text-white ml-4'
                        : darkReader
                          ? 'bg-slate-800 text-slate-200 mr-2'
                          : 'bg-slate-100 text-slate-800 mr-2'
                    }`}
                  >
                    <p className="whitespace-pre-wrap">{turn.text}</p>
                    {turn.role === 'assistant' && turn.modelUsed && (
                      <p className={`mt-1 text-[10px] ${darkReader ? 'text-slate-400' : 'text-slate-500'}`}>
                        Generated with {turn.modelUsed}
                      </p>
                    )}
                  </div>
                ))}
                {asking && (
                  <div className={`rounded-lg px-3 py-2 text-xs ${darkReader ? 'bg-slate-800 text-slate-300' : 'bg-slate-100 text-slate-600'}`}>
                    {askingBusy
                      ? 'Gemini is busy right now. Trying a backup model...'
                      : 'Reading document...'}
                  </div>
                )}
              </div>
            )}

            {askError && (
              <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2 flex items-center justify-between gap-2">
                <span>{askError}</span>
                {lastFailedQuestion && (
                  <button
                    type="button"
                    disabled={asking}
                    onClick={() => handleAskQuestion(lastFailedQuestion, true)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-red-800 bg-white border border-red-200 hover:bg-red-100 rounded-md shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Retry</span>
                  </button>
                )}
              </div>
            )}

            {/* Question Form */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleAskQuestion();
              }}
              className="flex items-center gap-2 pt-1"
            >
              <div className="relative flex-1">
                <MessageSquare className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={questionInput}
                  onChange={(e) => setQuestionInput(e.target.value)}
                  maxLength={500}
                  placeholder="Ask about this doc..."
                  className={`w-full rounded-lg border pl-8 pr-3 py-2 text-xs focus:outline-none focus:border-[#0A66C2] ${
                    darkReader
                      ? 'bg-slate-950 border-slate-700 text-slate-100 placeholder:text-slate-500'
                      : 'bg-white border-slate-200 text-slate-900 placeholder:text-slate-400'
                  }`}
                />
              </div>
              <button
                type="submit"
                disabled={asking || !questionInput.trim()}
                aria-label="Send question"
                className="p-2 text-white bg-[#0A66C2] hover:bg-[#004182] rounded-lg transition-colors disabled:opacity-50 cursor-pointer shrink-0"
              >
                <Send className="w-3.5 h-3.5" />
              </button>
            </form>
          </div>
        </aside>
      </div>
    </div>
  );
};
