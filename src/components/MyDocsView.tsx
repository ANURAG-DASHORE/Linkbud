import React, { useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Trash2,
  Upload,
} from 'lucide-react';
import type { MarkdownDocPost } from '../types';
import { formatRelativeTime, getShareableDocUrl, sourceTypeLabel } from '../utils/format';
import { splitMarkdownIntoSlides } from '../utils/linkedinFormatter';
import { exportMarkdownCarouselPdf, exportPlannedCarouselPdf } from '../utils/carouselPdf';

interface MyDocsViewProps {
  docs: MarkdownDocPost[];
  loading: boolean;
  persistenceNote?: string | null;
  onOpenStandalone: (slug: string) => void;
  onOpenStudio: () => void;
  onDeleteDoc: (id: string) => Promise<void>;
  onImportedDocs: (merged: MarkdownDocPost[]) => void;
}

export const MyDocsView: React.FC<MyDocsViewProps> = ({
  docs,
  loading,
  persistenceNote,
  onOpenStandalone,
  onOpenStudio,
  onDeleteDoc,
  onImportedDocs,
}) => {
  const [copiedSlug, setCopiedSlug] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importSuccess, setImportSuccess] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleCopy = async (slug: string) => {
    try {
      await navigator.clipboard.writeText(getShareableDocUrl(slug));
      setCopiedSlug(slug);
      setTimeout(() => setCopiedSlug(null), 1800);
    } catch {
      // Ignore clipboard permission failure
    }
  };

  const handleExportJson = () => {
    window.location.href = '/api/store/export';
  };

  const handleImportJson = async (file: File | undefined) => {
    if (!file) return;
    setImporting(true);
    setImportError(null);
    setImportSuccess(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await fetch('/api/store/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to import JSON.');
      onImportedDocs(data.posts);
      setImportSuccess('Documents imported and merged into your workspace.');
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Invalid JSON backup file.');
    } finally {
      setImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleDownloadPdf = (doc: MarkdownDocPost) => {
    if (doc.plannedSlides && doc.plannedSlides.length > 0) {
      exportPlannedCarouselPdf({
        docTitle: doc.docTitle,
        authorName: doc.author.name,
        sourceLabel: doc.sourceLabel,
        plannedSlides: doc.plannedSlides,
      });
      return;
    }
    exportMarkdownCarouselPdf({
      docTitle: doc.docTitle,
      authorName: doc.author.name,
      sourceLabel: doc.sourceLabel,
      slides: splitMarkdownIntoSlides(doc.markdown, doc.docTitle),
    });
  };

  return (
    <div className="max-w-[1160px] mx-auto px-4 sm:px-6 py-8 space-y-6">
      <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-bold text-slate-900">
            My Published Docs
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Shareable <span className="font-mono">/v/slug</span> Markdown pages with per-document OpenGraph covers. Export or import JSON to back up your demo data.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            onChange={(e) => handleImportJson(e.target.files?.[0])}
            className="hidden"
          />
          <button
            type="button"
            onClick={handleExportJson}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200/70 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export JSON</span>
          </button>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={importing}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>{importing ? 'Importing...' : 'Import JSON'}</span>
          </button>
        </div>
      </div>

      {persistenceNote && (
        <div className="bg-amber-50 border border-amber-200 text-amber-900 text-xs rounded-lg px-4 py-3">
          {persistenceNote}
        </div>
      )}

      {importError && (
        <div className="bg-red-50 border border-red-200 text-red-700 text-xs rounded-lg px-4 py-3">
          {importError}
        </div>
      )}
      {importSuccess && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs rounded-lg px-4 py-3">
          {importSuccess}
        </div>
      )}

      {loading ? (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-3 animate-pulse">
          <div className="h-10 bg-slate-100 rounded" />
          <div className="h-10 bg-slate-100 rounded" />
          <div className="h-10 bg-slate-100 rounded" />
        </div>
      ) : docs.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-12 text-center space-y-3">
          <FileText className="w-8 h-8 text-slate-400 mx-auto" />
          <h2 className="font-display text-base font-semibold text-slate-900">
            No published documents yet
          </h2>
          <p className="text-xs text-slate-500 max-w-sm mx-auto">
            Create your first LinkedIn Carousel PDF and shareable Markdown page in Studio.
          </p>
          <button
            type="button"
            onClick={onOpenStudio}
            className="px-4 py-2 text-xs font-semibold text-white bg-[#0A66C2] hover:bg-[#004182] rounded-lg cursor-pointer"
          >
            Open Studio
          </button>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
                  <th className="py-3 px-4 font-semibold">Document</th>
                  <th className="py-3 px-4 font-semibold whitespace-nowrap">Date</th>
                  <th className="py-3 px-4 font-semibold">Share Link</th>
                  <th className="py-3 px-4 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {docs.map((doc) => {
                  const fullUrl = getShareableDocUrl(doc.slug);
                  return (
                    <tr key={doc.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-3.5 px-4 max-w-[360px]">
                        <button
                          type="button"
                          onClick={() => onOpenStandalone(doc.slug)}
                          className="font-display font-semibold text-slate-900 hover:text-[#0A66C2] text-left line-clamp-1 cursor-pointer"
                        >
                          {doc.docTitle}
                        </button>
                        <div className="text-xs text-slate-500 mt-0.5 flex items-center gap-2 truncate">
                          <span>{sourceTypeLabel(doc.sourceType)}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono truncate">{doc.sourceLabel}</span>
                        </div>
                      </td>

                      <td className="py-3.5 px-4 text-xs text-slate-500 whitespace-nowrap tabular-nums">
                        {formatRelativeTime(doc.createdAt)}
                      </td>

                      <td className="py-3.5 px-4 max-w-[260px]">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs text-slate-600 truncate">
                            /v/{doc.slug}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleCopy(doc.slug)}
                            className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200/70 rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            {copiedSlug === doc.slug ? (
                              <Check className="w-3 h-3 text-emerald-600" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                            <span>{copiedSlug === doc.slug ? 'Copied' : 'Copy'}</span>
                          </button>
                        </div>
                      </td>

                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleDownloadPdf(doc)}
                            title="Download LinkedIn Carousel PDF"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 hover:bg-slate-50 rounded-md cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>PDF</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => onOpenStandalone(doc.slug)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#0A66C2] border border-[#0A66C2]/30 hover:bg-[#0A66C2]/10 rounded-md cursor-pointer"
                          >
                            <span>Open</span>
                          </button>

                          <a
                            href={`https://www.linkedin.com/post-inspector/inspect/${encodeURIComponent(fullUrl)}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            title="Refresh LinkedIn preview cache"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 hover:bg-slate-50 rounded-md"
                          >
                            <span>Test on LinkedIn</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>

                          <button
                            type="button"
                            onClick={() => onDeleteDoc(doc.id)}
                            aria-label={`Delete ${doc.docTitle}`}
                            className="p-1.5 text-slate-400 hover:text-red-600 rounded-md cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
