import React from 'react';
import { ArrowRight, CheckCircle2, XCircle } from 'lucide-react';

interface HowItWorksViewProps {
  onOpenStudio: () => void;
}

export const HowItWorksView: React.FC<HowItWorksViewProps> = ({ onOpenStudio }) => {
  return (
    <div className="max-w-[960px] mx-auto px-4 sm:px-6 py-8 space-y-6">
      <section className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8 space-y-3">
        <p className="text-xs font-semibold text-[#0A66C2]">How LinkedIn Handles Markdown</p>
        <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
          What Works Inside LinkedIn — And What Does Not
        </h1>
        <p className="text-[15px] leading-relaxed text-slate-600 max-w-3xl">
          LinkedIn does not render raw Markdown syntax inside posts, and external apps cannot inject live HTML widgets into the LinkedIn feed for other users. Instead, Linkbud uses Gemini to turn your Markdown into the three formats LinkedIn natively supports.
        </p>
      </section>

      <section className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8 space-y-4">
        <h2 className="font-display text-lg font-bold text-slate-900">
          Capabilities &amp; Platform Boundaries
        </h2>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-xs text-slate-500">
                <th className="py-3 pr-4 font-semibold">Format / Behavior</th>
                <th className="py-3 px-4 font-semibold">Works in LinkedIn?</th>
                <th className="py-3 pl-4 font-semibold">How It Appears to Viewers</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              <tr>
                <td className="py-3.5 pr-4 font-medium">Swipeable Carousel PDF</td>
                <td className="py-3.5 px-4">
                  <span className="inline-flex items-center gap-1.5 text-emerald-700 font-medium">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>Yes, inside feed</span>
                  </span>
                </td>
                <td className="py-3.5 pl-4 text-slate-600">
                  Gemini plans 6–10 slides keeping code blocks and tables verbatim; LinkedIn renders the uploaded PDF natively in-feed.
                </td>
              </tr>
              <tr>
                <td className="py-3.5 pr-4 font-medium">Unicode-Formatted Post Text</td>
                <td className="py-3.5 px-4">
                  <span className="inline-flex items-center gap-1.5 text-emerald-700 font-medium">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>Yes, inside post body</span>
                  </span>
                </td>
                <td className="py-3.5 pl-4 text-slate-600">
                  Gemini drafts 3 post variants formatted with bold, italic, monospace, and clean bullets that survive LinkedIn paste.
                </td>
              </tr>
              <tr>
                <td className="py-3.5 pr-4 font-medium">OpenGraph Link Preview (`/v/:slug`)</td>
                <td className="py-3.5 px-4">
                  <span className="inline-flex items-center gap-1.5 text-emerald-700 font-medium">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>Yes, as link card</span>
                  </span>
                </td>
                <td className="py-3.5 pl-4 text-slate-600">
                  Shows a generated 1200×630 PNG cover image and title; clicking opens the full rendered Markdown page with Gemini Q&amp;A.
                </td>
              </tr>
              <tr>
                <td className="py-3.5 pr-4 font-medium">Live Interactive Markdown inside `linkedin.com`</td>
                <td className="py-3.5 px-4">
                  <span className="inline-flex items-center gap-1.5 text-red-700 font-medium">
                    <XCircle className="w-4 h-4 shrink-0" />
                    <span>Not supported</span>
                  </span>
                </td>
                <td className="py-3.5 pl-4 text-slate-600">
                  LinkedIn strips Markdown syntax (`#`, ` ``` `, tables) from post text and blocks external scripts inside its feed.
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div className="pt-4 border-t border-slate-100 flex items-center justify-between gap-4">
          <p className="text-xs text-slate-500">
            Tip: Use <span className="font-medium text-slate-700">Test on LinkedIn</span> after publishing to refresh LinkedIn&apos;s OpenGraph preview cache.
          </p>
          <button
            type="button"
            onClick={onOpenStudio}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#0A66C2] hover:bg-[#004182] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <span>Back to Studio</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </section>
    </div>
  );
};
