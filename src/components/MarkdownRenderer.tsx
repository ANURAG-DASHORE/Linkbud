import React, { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Copy } from 'lucide-react';
import { isSafeHttpUrl } from '../utils/format';

interface MarkdownRendererProps {
  markdown: string;
  compact?: boolean;
  darkSurface?: boolean;
}

function slugifyHeading(children: React.ReactNode): string {
  const text = React.Children.toArray(children)
    .map((c) => (typeof c === 'string' || typeof c === 'number' ? String(c) : ''))
    .join('');
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-');
}

const CodeBlock: React.FC<{
  language: string;
  value: string;
  darkSurface?: boolean;
}> = ({ language, value, darkSurface }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard fallback ignored cleanly
    }
  };

  return (
    <div
      className={`my-4 rounded-lg border overflow-hidden ${
        darkSurface
          ? 'bg-slate-950 border-slate-800'
          : 'bg-slate-900 border-slate-800'
      }`}
    >
      <div className="flex items-center justify-between px-3.5 py-2 border-b border-slate-800 text-xs text-slate-400">
        <span className="font-mono">{language || 'text'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1.5 text-slate-300 hover:text-white transition-colors cursor-pointer"
        >
          {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre className="p-3.5 overflow-x-auto text-[13px] leading-relaxed text-slate-100 font-mono">
        <code>{value}</code>
      </pre>
    </div>
  );
};

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = ({
  markdown,
  compact = false,
  darkSurface = false,
}) => {
  const textPrimary = darkSurface ? 'text-slate-100' : 'text-slate-900';
  const textBody = darkSurface ? 'text-slate-300' : 'text-slate-700';
  const textMuted = darkSurface ? 'text-slate-400' : 'text-slate-500';
  const borderSubtle = darkSurface ? 'border-slate-800' : 'border-slate-200';
  const inlineCodeBg = darkSurface
    ? 'bg-slate-800 text-slate-200 border-slate-700'
    : 'bg-slate-100 text-slate-800 border-slate-200';

  return (
    <div className={compact ? 'text-[14px] leading-relaxed' : 'text-[15.5px] leading-[1.7]'}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: ({ children }) => (
            <h1
              id={slugifyHeading(children)}
              className={`font-display font-bold tracking-tight text-wrap-balance ${textPrimary} ${
                compact ? 'text-xl mt-2 mb-3' : 'text-2xl sm:text-3xl mt-2 mb-4 pb-3 border-b ' + borderSubtle
              }`}
            >
              {children}
            </h1>
          ),
          h2: ({ children }) => (
            <h2
              id={slugifyHeading(children)}
              className={`font-display font-semibold tracking-tight ${textPrimary} ${
                compact ? 'text-base mt-5 mb-2' : 'text-xl mt-7 mb-3 pb-2 border-b ' + borderSubtle
              }`}
            >
              {children}
            </h2>
          ),
          h3: ({ children }) => (
            <h3
              id={slugifyHeading(children)}
              className={`font-display font-semibold ${textPrimary} ${
                compact ? 'text-sm mt-4 mb-1.5' : 'text-lg mt-5 mb-2'
              }`}
            >
              {children}
            </h3>
          ),
          p: ({ children }) => <p className={`${textBody} my-3`}>{children}</p>,
          ul: ({ children }) => (
            <ul className={`${textBody} my-3 pl-5 list-disc space-y-1.5`}>{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className={`${textBody} my-3 pl-5 list-decimal space-y-1.5`}>{children}</ol>
          ),
          li: ({ children }) => <li className="leading-relaxed">{children}</li>,
          a: ({ href, children }) => {
            if (!isSafeHttpUrl(href)) {
              return <span className={textMuted}>{children}</span>;
            }
            return (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[#0A66C2] hover:underline font-medium break-words"
              >
                {children}
              </a>
            );
          },
          img: ({ src, alt }) => {
            if (!isSafeHttpUrl(src)) return null;
            return (
              <img
                src={src}
                alt={alt || 'Embedded document visual'}
                referrerPolicy="no-referrer"
                className={`my-4 max-w-full rounded-lg border ${borderSubtle}`}
              />
            );
          },
          blockquote: ({ children }) => (
            <blockquote
              className={`my-4 rounded-lg border px-4 py-3 text-sm ${
                darkSurface
                  ? 'bg-slate-900/70 border-slate-700 text-slate-300'
                  : 'bg-slate-50 border-slate-200 text-slate-700'
              }`}
            >
              {children}
            </blockquote>
          ),
          hr: () => <hr className={`my-6 border-0 border-t ${borderSubtle}`} />,
          table: ({ children }) => (
            <div className={`my-4 overflow-x-auto rounded-lg border ${borderSubtle}`}>
              <table className="w-full text-left border-collapse text-sm">{children}</table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className={darkSurface ? 'bg-slate-900 text-slate-200' : 'bg-slate-50 text-slate-800'}>
              {children}
            </thead>
          ),
          th: ({ children }) => (
            <th className={`px-3.5 py-2.5 font-semibold border-b ${borderSubtle} whitespace-nowrap`}>
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className={`px-3.5 py-2.5 border-b ${borderSubtle} ${textBody} tabular-nums`}>
              {children}
            </td>
          ),
          input: ({ checked, type }) => {
            if (type !== 'checkbox') return null;
            return (
              <input
                type="checkbox"
                checked={Boolean(checked)}
                readOnly
                aria-label="Task item"
                className="mr-2 accent-[#0A66C2] rounded align-middle"
              />
            );
          },
          pre: ({ children }) => <>{children}</>,
          code: ({ className, children, ...props }) => {
            const match = /language-(\w+)/.exec(className || '');
            const text = String(children).replace(/\n$/, '');
            const isBlock = Boolean(match) || text.includes('\n');
            if (isBlock) {
              return <CodeBlock language={match?.[1] || 'code'} value={text} darkSurface={darkSurface} />;
            }
            return (
              <code
                {...props}
                className={`px-1.5 py-0.5 text-[0.87em] rounded border font-mono ${inlineCodeBg}`}
              >
                {children}
              </code>
            );
          },
        }}
      >
        {markdown}
      </ReactMarkdown>
    </div>
  );
};
