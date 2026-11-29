export interface MarkdownSlide {
  slideNumber: number;
  totalSlides: number;
  title: string;
  markdown: string;
}

function mapCharRange(
  input: string,
  upperStart: number,
  lowerStart: number,
  digitStart?: number
): string {
  let out = '';
  for (const ch of input) {
    const code = ch.charCodeAt(0);
    if (code >= 65 && code <= 90) {
      out += String.fromCodePoint(upperStart + (code - 65));
    } else if (code >= 97 && code <= 122) {
      out += String.fromCodePoint(lowerStart + (code - 97));
    } else if (digitStart !== undefined && code >= 48 && code <= 57) {
      out += String.fromCodePoint(digitStart + (code - 48));
    } else {
      out += ch;
    }
  }
  return out;
}

export function toUnicodeBold(text: string): string {
  // Mathematical Sans-Serif Bold: A=0x1D5D4, a=0x1D5EE, 0=0x1D7EC
  return mapCharRange(text, 0x1d5d4, 0x1d5ee, 0x1d7ec);
}

export function toUnicodeItalic(text: string): string {
  // Mathematical Sans-Serif Italic: A=0x1D608, a=0x1D622
  return mapCharRange(text, 0x1d608, 0x1d622);
}

export function toUnicodeMono(text: string): string {
  // Mathematical Monospace: A=0x1D670, a=0x1D68A, 0=0x1D7F6
  return mapCharRange(text, 0x1d670, 0x1d68a, 0x1d7f6);
}

function formatInlineMarkdownForLinkedIn(line: string): string {
  // Links [label](url) -> label (url)
  let result = line.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1 ($2)');
  // Inline code `code`
  result = result.replace(/`([^`]+)`/g, (_, code: string) => toUnicodeMono(code));
  // Bold **text** or __text__
  result = result.replace(/\*\*([^*]+)\*\*/g, (_, txt: string) => toUnicodeBold(txt));
  result = result.replace(/__([^_]+)__/g, (_, txt: string) => toUnicodeBold(txt));
  // Italic *text* or _text_ (avoid touching underscores inside URLs)
  result = result.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s.,!?;:)]|$)/g, (_, pre: string, txt: string) => {
    return `${pre}${toUnicodeItalic(txt)}`;
  });
  return result;
}

export function markdownToLinkedInUnicode(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const output: string[] = [];
  let inCodeBlock = false;
  let codeLines: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (trimmed.startsWith('```')) {
      if (!inCodeBlock) {
        inCodeBlock = true;
        codeLines = [];
      } else {
        inCodeBlock = false;
        output.push('');
        for (const cl of codeLines) {
          output.push(cl.trim() ? `  ${toUnicodeMono(cl)}` : '');
        }
        output.push('');
      }
      continue;
    }

    if (inCodeBlock) {
      codeLines.push(raw);
      continue;
    }

    if (!trimmed) {
      output.push('');
      continue;
    }

    if (/^---+$/.test(trimmed)) {
      output.push('──────────');
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      const cleanHeading = headingMatch[2].replace(/[`*_~]/g, '').trim();
      output.push('');
      output.push(toUnicodeBold(cleanHeading.toUpperCase()));
      continue;
    }

    // Markdown table separator row: skip | :--- | :--- |
    if (/^\|?[\s:-]+\|[\s|:-]+\|?$/.test(trimmed)) {
      continue;
    }

    // Markdown table row
    if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
      const cells = trimmed
        .slice(1, -1)
        .split('|')
        .map((c) => formatInlineMarkdownForLinkedIn(c.trim()));
      output.push(cells.join('  ·  '));
      continue;
    }

    // Task checkboxes
    if (/^[-*]\s+\[[xX]\]\s+/.test(trimmed)) {
      const text = trimmed.replace(/^[-*]\s+\[[xX]\]\s+/, '');
      output.push(`☑ ${formatInlineMarkdownForLinkedIn(text)}`);
      continue;
    }
    if (/^[-*]\s+\[\s\]\s+/.test(trimmed)) {
      const text = trimmed.replace(/^[-*]\s+\[\s\]\s+/, '');
      output.push(`☐ ${formatInlineMarkdownForLinkedIn(text)}`);
      continue;
    }

    // Bullet lists (-, *, •, →)
    if (/^[-*]\s+/.test(trimmed)) {
      const text = trimmed.replace(/^[-*]\s+/, '');
      output.push(`• ${formatInlineMarkdownForLinkedIn(text)}`);
      continue;
    }
    if (/^[•→]\s+/.test(trimmed)) {
      const marker = trimmed[0];
      const text = trimmed.slice(1).trim();
      output.push(`${marker} ${formatInlineMarkdownForLinkedIn(text)}`);
      continue;
    }

    // Numbered list items -> one bullet per line
    if (/^\d+\.\s+/.test(trimmed)) {
      const text = trimmed.replace(/^\d+\.\s+/, '');
      output.push(`• ${formatInlineMarkdownForLinkedIn(text)}`);
      continue;
    }

    // Blockquotes
    if (/^>\s?/.test(trimmed)) {
      const text = trimmed.replace(/^>\s?/, '');
      output.push(`❝ ${formatInlineMarkdownForLinkedIn(text)} ❞`);
      continue;
    }

    output.push(formatInlineMarkdownForLinkedIn(trimmed));
  }

  return output.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function splitMarkdownIntoSlides(markdown: string, docTitle: string): MarkdownSlide[] {
  const normalized = markdown.trim();
  if (!normalized) {
    return [{ slideNumber: 1, totalSlides: 1, title: docTitle || 'Slide 1', markdown: '' }];
  }

  // First split on explicit --- slide breaks (outside code fences)
  const lines = normalized.split(/\r?\n/);
  const explicitChunks: string[] = [];
  let buffer: string[] = [];
  let inFence = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('```')) {
      inFence = !inFence;
    }
    if (!inFence && /^---+$/.test(trimmed) && buffer.length > 0) {
      explicitChunks.push(buffer.join('\n').trim());
      buffer = [];
      continue;
    }
    buffer.push(line);
  }
  if (buffer.length > 0) {
    explicitChunks.push(buffer.join('\n').trim());
  }

  // If no explicit --- splits, split intelligently by H2 headings (## )
  let rawSlides: string[] = [];
  if (explicitChunks.length > 1) {
    rawSlides = explicitChunks.filter(Boolean);
  } else {
    let current: string[] = [];
    let fence = false;
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.startsWith('```')) fence = !fence;
      if (!fence && /^##\s+/.test(trimmed) && current.length > 2) {
        rawSlides.push(current.join('\n').trim());
        current = [line];
      } else {
        current.push(line);
      }
    }
    if (current.length > 0) {
      rawSlides.push(current.join('\n').trim());
    }
  }

  // Further cap very tall slides (~18 non-empty lines max outside code) so slides stay readable
  const balancedSlides: string[] = [];
  for (const chunk of rawSlides) {
    const chunkLines = chunk.split(/\r?\n/);
    if (chunkLines.length <= 22) {
      balancedSlides.push(chunk);
      continue;
    }

    let part: string[] = [];
    let fence = false;
    for (const line of chunkLines) {
      if (line.trim().startsWith('```')) fence = !fence;
      part.push(line);
      if (!fence && part.length >= 18 && line.trim() === '') {
        balancedSlides.push(part.join('\n').trim());
        part = [];
      }
    }
    if (part.length > 0) {
      balancedSlides.push(part.join('\n').trim());
    }
  }

  const finalList = balancedSlides.filter(Boolean);
  return finalList.map((md, idx) => {
    const heading = md.match(/^#{1,3}\s+(.+)$/m);
    const title = heading
      ? heading[1].replace(/[`*_~]/g, '').trim()
      : idx === 0
        ? docTitle
        : `Section ${idx + 1}`;
    return {
      slideNumber: idx + 1,
      totalSlides: finalList.length,
      title,
      markdown: md,
    };
  });
}
