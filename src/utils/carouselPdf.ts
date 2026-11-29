import { jsPDF } from 'jspdf';
import type { PlannedSlide } from '../types';
import type { MarkdownSlide } from './linkedinFormatter';

interface FallbackPdfOptions {
  docTitle: string;
  authorName: string;
  sourceLabel: string;
  slides: MarkdownSlide[];
}

interface PlannedPdfOptions {
  docTitle: string;
  authorName: string;
  sourceLabel: string;
  plannedSlides: PlannedSlide[];
}

function stripInlineFormatting(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1 ($2)')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1');
}

function renderCodeBox(
  pdf: jsPDF,
  codeText: string,
  marginX: number,
  y: number,
  contentWidth: number,
  bottomLimit: number
): number {
  const cleaned = codeText
    .replace(/^```[^\n]*\n?/, '')
    .replace(/\n?```$/, '')
    .trimEnd();
  if (!cleaned) return y;

  const lines = cleaned.split(/\r?\n/);
  pdf.setFont('courier', 'normal');
  pdf.setFontSize(9.5);
  const lineHeight = 13.5;
  const wrapped: string[] = [];

  for (const line of lines) {
    const parts = pdf.splitTextToSize(line || ' ', contentWidth - 24) as string[];
    wrapped.push(...parts);
  }

  const boxHeight = Math.min(wrapped.length * lineHeight + 22, bottomLimit - y);
  if (boxHeight < 28) return y;

  pdf.setFillColor(15, 23, 42);
  pdf.roundedRect(marginX, y - 6, contentWidth, boxHeight, 6, 6, 'F');
  pdf.setTextColor(241, 245, 249);

  let cy = y + 10;
  for (const wl of wrapped) {
    if (cy > y - 6 + boxHeight - 8) break;
    pdf.text(wl, marginX + 12, cy);
    cy += lineHeight;
  }

  return y + boxHeight + 12;
}

function renderMarkdownTable(
  pdf: jsPDF,
  tableText: string,
  marginX: number,
  y: number,
  contentWidth: number,
  bottomLimit: number
): number {
  const rows: string[][] = [];
  for (const raw of tableText.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (!trimmed.startsWith('|')) continue;
    if (/^\|?[\s:-]+\|[\s|:-]+\|?$/.test(trimmed)) continue;
    rows.push(
      trimmed
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map((c) => c.trim())
    );
  }
  if (rows.length === 0) return y;

  const colCount = Math.max(...rows.map((r) => r.length), 1);
  const colWidth = contentWidth / colCount;
  const rowHeight = 25;

  for (let rIdx = 0; rIdx < rows.length; rIdx++) {
    if (y + rowHeight > bottomLimit) break;
    const row = rows[rIdx];
    const isHeader = rIdx === 0;
    if (isHeader) {
      pdf.setFillColor(241, 245, 249);
      pdf.rect(marginX, y - 10, contentWidth, rowHeight, 'F');
    }
    pdf.setDrawColor(226, 232, 240);
    pdf.rect(marginX, y - 10, contentWidth, rowHeight, 'S');

    pdf.setFont('helvetica', isHeader ? 'bold' : 'normal');
    pdf.setFontSize(9.5);
    pdf.setTextColor(isHeader ? 15 : 51, isHeader ? 23 : 65, isHeader ? 42 : 85);

    row.forEach((cell, cIdx) => {
      const clean = stripInlineFormatting(cell);
      const clipped = (pdf.splitTextToSize(clean, colWidth - 10) as string[])[0] || '';
      pdf.text(clipped, marginX + cIdx * colWidth + 6, y + 5);
    });
    y += rowHeight;
  }

  return y + 12;
}

export function exportPlannedCarouselPdf({
  docTitle,
  authorName,
  sourceLabel,
  plannedSlides,
}: PlannedPdfOptions): void {
  const pageWidth = 540;
  const pageHeight = 675;
  const marginX = 44;
  const contentWidth = pageWidth - marginX * 2;
  const bottomLimit = pageHeight - 82;

  const pdf = new jsPDF({
    orientation: 'portrait',
    unit: 'pt',
    format: [pageWidth, pageHeight],
  });

  const total = plannedSlides.length;

  plannedSlides.forEach((slide, idx) => {
    if (idx > 0) pdf.addPage([pageWidth, pageHeight], 'portrait');

    const isHook = slide.kind === 'hook';
    const isCta = slide.kind === 'cta';

    if (isHook) {
      pdf.setFillColor(15, 23, 42);
      pdf.rect(0, 0, pageWidth, pageHeight, 'F');
      pdf.setFillColor(10, 102, 194);
      pdf.rect(0, 0, pageWidth, 8, 'F');

      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(10);
      pdf.setTextColor(96, 165, 250);
      pdf.text(`1 / ${total}  ·  ${sourceLabel}`, marginX, 46);

      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(28);
      pdf.setTextColor(255, 255, 255);
      const titleWrapped = pdf.splitTextToSize(stripInlineFormatting(slide.title), contentWidth) as string[];
      let y = 165;
      for (const line of titleWrapped) {
        pdf.text(line, marginX, y);
        y += 36;
      }

      y += 16;
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(14);
      pdf.setTextColor(203, 213, 225);
      const hookWrapped = pdf.splitTextToSize(stripInlineFormatting(slide.speakerHook), contentWidth) as string[];
      for (const line of hookWrapped) {
        pdf.text(line, marginX, y);
        y += 22;
      }

      if (slide.bullets.length > 0) {
        y += 20;
        pdf.setFontSize(12);
        pdf.setTextColor(148, 163, 184);
        for (const b of slide.bullets.slice(0, 3)) {
          const bLines = pdf.splitTextToSize(`• ${stripInlineFormatting(b)}`, contentWidth) as string[];
          for (const bl of bLines) {
            if (y > bottomLimit) break;
            pdf.text(bl, marginX, y);
            y += 19;
          }
          y += 4;
        }
      }

      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(10);
      pdf.setTextColor(148, 163, 184);
      pdf.text(`${authorName}  ·  Linkbud`, marginX, pageHeight - 28);
      pdf.text('Swipe ->', pageWidth - marginX, pageHeight - 28, { align: 'right' });
      return;
    }

    // Standard / Code / Table / CTA slide
    pdf.setFillColor(255, 255, 255);
    pdf.rect(0, 0, pageWidth, pageHeight, 'F');
    pdf.setFillColor(10, 102, 194);
    pdf.rect(0, 0, pageWidth, 6, 'F');

    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(9.5);
    pdf.setTextColor(100, 116, 139);
    const headerTitle = docTitle.length > 50 ? `${docTitle.slice(0, 47)}...` : docTitle;
    pdf.text(headerTitle, marginX, 34);
    pdf.text(`${idx + 1} / ${total}`, pageWidth - marginX, 34, { align: 'right' });

    pdf.setDrawColor(226, 232, 240);
    pdf.setLineWidth(0.75);
    pdf.line(marginX, 45, pageWidth - marginX, 45);

    let y = 84;
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(isCta ? 22 : 19);
    pdf.setTextColor(15, 23, 42);
    const titleLines = pdf.splitTextToSize(stripInlineFormatting(slide.title), contentWidth) as string[];
    for (const tl of titleLines) {
      pdf.text(tl, marginX, y);
      y += 26;
    }
    y += 10;

    if (slide.bullets.length > 0) {
      for (const bullet of slide.bullets) {
        if (y > bottomLimit) break;
        const clean = stripInlineFormatting(bullet);
        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(13);
        const wrapped = pdf.splitTextToSize(clean, contentWidth - 18) as string[];
        wrapped.forEach((wl, wIdx) => {
          if (y > bottomLimit) return;
          if (wIdx === 0) {
            pdf.setTextColor(10, 102, 194);
            pdf.text('•', marginX, y);
          }
          pdf.setTextColor(51, 65, 85);
          pdf.text(wl, marginX + 16, y);
          y += 20;
        });
        y += 8;
      }
    }

    if (slide.codeOrTable) {
      const trimmed = slide.codeOrTable.trim();
      if (trimmed.startsWith('|')) {
        y = renderMarkdownTable(pdf, trimmed, marginX, y + 4, contentWidth, bottomLimit);
      } else {
        y = renderCodeBox(pdf, trimmed, marginX, y + 4, contentWidth, bottomLimit);
      }
    }

    // Speaker Hook Callout near bottom
    if (slide.speakerHook) {
      const hookLines = pdf.splitTextToSize(stripInlineFormatting(slide.speakerHook), contentWidth - 24) as string[];
      const boxH = hookLines.length * 15 + 16;
      const boxY = Math.min(Math.max(y + 8, pageHeight - 108), pageHeight - 62 - boxH);
      if (boxY > y - 4) {
        pdf.setFillColor(248, 250, 252);
        pdf.setDrawColor(226, 232, 240);
        pdf.roundedRect(marginX, boxY, contentWidth, boxH, 6, 6, 'FD');
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(10.5);
        pdf.setTextColor(10, 102, 194);
        let hy = boxY + 18;
        for (const hl of hookLines) {
          pdf.text(hl, marginX + 12, hy);
          hy += 15;
        }
      }
    }

    pdf.setDrawColor(226, 232, 240);
    pdf.line(marginX, pageHeight - 40, pageWidth - marginX, pageHeight - 40);
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(9);
    pdf.setTextColor(100, 116, 139);
    const footerSource = sourceLabel.length > 34 ? `${sourceLabel.slice(0, 31)}...` : sourceLabel;
    pdf.text(`${authorName}  ·  ${footerSource}  ·  Linkbud`, marginX, pageHeight - 22);
    pdf.text(isCta ? 'Read full doc ->' : 'Swipe ->', pageWidth - marginX, pageHeight - 22, {
      align: 'right',
    });
  });

  const safeFilename =
    (docTitle || 'markdown-carousel')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48) || 'markdown-carousel';

  pdf.save(`${safeFilename}-linkedin-carousel.pdf`);
}

export function exportMarkdownCarouselPdf({
  docTitle,
  authorName,
  sourceLabel,
  slides,
}: FallbackPdfOptions): void {
  const converted: PlannedSlide[] = slides.map((s, idx) => {
    const lines = s.markdown
      .split(/\r?\n/)
      .filter((l) => l.trim() && !/^#{1,3}\s+/.test(l.trim()));

    if (s.markdown.includes('```')) {
      const match = s.markdown.match(/```[\s\S]*?```/);
      return {
        slideNumber: s.slideNumber,
        kind: 'code',
        title: s.title,
        bullets: lines.filter((l) => !l.startsWith('```')).slice(0, 2),
        codeOrTable: match ? match[0] : undefined,
        speakerHook: '',
      };
    }

    if (s.markdown.includes('|')) {
      const tableLines = lines.filter((l) => l.trim().startsWith('|'));
      return {
        slideNumber: s.slideNumber,
        kind: 'table',
        title: s.title,
        bullets: lines.filter((l) => !l.trim().startsWith('|')).slice(0, 2),
        codeOrTable: tableLines.join('\n'),
        speakerHook: '',
      };
    }

    return {
      slideNumber: s.slideNumber,
      kind: idx === 0 ? 'hook' : 'bullets',
      title: s.title,
      bullets: lines.slice(0, 4),
      speakerHook: '',
    };
  });

  exportPlannedCarouselPdf({
    docTitle,
    authorName,
    sourceLabel,
    plannedSlides: converted,
  });
}
