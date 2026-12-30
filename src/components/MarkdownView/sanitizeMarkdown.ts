import {closesFence, Fence, openingFence} from './codeFence';

const SAFE_EXTERNAL_URL = /^(?:https?:\/\/|mailto:)/i;
const SAFE_DATA_IMAGE_URI =
  /^data:image\/(?:png|jpe?g|gif|webp|bmp|avif)(?:;base64)?,[^\s]*$/i;

const hasControlChar = (value: string): boolean => {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
};

/**
 * Only allow external navigation schemes that cannot invoke arbitrary OS handlers
 * or execute scripts when a user taps a model-generated link.
 */
export const isSafeExternalUrl = (url: string): boolean => {
  const trimmed = url.trim();
  if (!trimmed || hasControlChar(trimmed)) {
    return false;
  }
  return SAFE_EXTERNAL_URL.test(trimmed);
};

const normalizeRefLabel = (label: string): string =>
  label.trim().replace(/\s+/g, ' ').toLowerCase();

const isSafeImageDestination = (rawDest: string): boolean => {
  let dest = rawDest.trim();
  if (dest.startsWith('<') && dest.endsWith('>')) {
    dest = dest.slice(1, -1).trim();
  }
  if (!dest || dest.includes('\\') || dest.includes('&')) {
    return false;
  }
  return SAFE_DATA_IMAGE_URI.test(dest);
};

const endOfBacktickRun = (text: string, start: number): number => {
  let end = start;
  while (end < text.length && text[end] === '`') {
    end++;
  }
  return end;
};

const findClosingBacktickRun = (
  text: string,
  from: number,
  length: number,
): number => {
  let i = from;
  while (i < text.length) {
    if (text[i] !== '`') {
      i++;
      continue;
    }
    const runEnd = endOfBacktickRun(text, i);
    if (runEnd - i === length) {
      return runEnd;
    }
    i = runEnd;
  }
  return -1;
};

/**
 * Finds the matching `]` for a `[` at `openBracket`, honoring backslash
 * escapes, inline code spans, and nested square brackets.
 */
const findClosingBracket = (text: string, openBracket: number): number => {
  let depth = 0;
  let i = openBracket;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '`') {
      const runEnd = endOfBacktickRun(text, i);
      const spanEnd = findClosingBacktickRun(text, runEnd, runEnd - i);
      i = spanEnd === -1 ? runEnd : spanEnd;
      continue;
    }
    if (ch === '[') {
      depth++;
    } else if (ch === ']') {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
    i++;
  }
  return -1;
};

interface InlineDestinationMatch {
  dest: string;
  closeParen: number;
}

/**
 * Parses a CommonMark inline link/image destination `(...)` starting at `(`.
 * Returns null if the parenthesis is not closed.
 */
const parseInlineDestination = (
  text: string,
  openParen: number,
): InlineDestinationMatch | null => {
  let i = openParen + 1;
  while (i < text.length && /\s/.test(text[i])) {
    i++;
  }
  if (i >= text.length) {
    return null;
  }

  let dest = '';
  if (text[i] === '<') {
    const destStart = i;
    i++;
    while (i < text.length && text[i] !== '>' && text[i] !== '\n') {
      if (text[i] === '\\' && i + 1 < text.length) {
        i += 2;
        continue;
      }
      i++;
    }
    if (i >= text.length || text[i] !== '>') {
      return null;
    }
    dest = text.slice(destStart, i + 1);
    i++;
  } else {
    const destStart = i;
    let parenDepth = 0;
    while (i < text.length) {
      const ch = text[i];
      if (ch === '\\' && i + 1 < text.length) {
        i += 2;
        continue;
      }
      if (/\s/.test(ch)) {
        break;
      }
      if (ch === '(') {
        parenDepth++;
      } else if (ch === ')') {
        if (parenDepth === 0) {
          break;
        }
        parenDepth--;
      }
      i++;
    }
    dest = text.slice(destStart, i);
  }

  // Skip optional whitespace and optional CommonMark title before closing `)`.
  while (i < text.length && /\s/.test(text[i])) {
    i++;
  }
  if (i < text.length && text[i] === ')') {
    return {dest, closeParen: i};
  }
  if (
    i < text.length &&
    (text[i] === '"' || text[i] === "'" || text[i] === '(')
  ) {
    const closeQuote = text[i] === '(' ? ')' : text[i];
    i++;
    while (i < text.length && text[i] !== closeQuote) {
      if (text[i] === '\\' && i + 1 < text.length) {
        i += 2;
        continue;
      }
      i++;
    }
    if (i >= text.length) {
      return null;
    }
    i++;
    while (i < text.length && /\s/.test(text[i])) {
      i++;
    }
    if (i < text.length && text[i] === ')') {
      return {dest, closeParen: i};
    }
  }
  return null;
};

interface ReferenceTable {
  all: Set<string>;
  safe: Set<string>;
}

const REF_DEF_RE =
  /^[ \t]{0,3}\[([^\]\n]+)\]:[ \t]*(?:\n[ \t]*)?(?:(<[^>\n]*>)|(\S+))/gm;

const collectReferenceDefinitions = (
  nonFencedChunks: string[],
): ReferenceTable => {
  const all = new Set<string>();
  const safe = new Set<string>();
  for (const chunk of nonFencedChunks) {
    REF_DEF_RE.lastIndex = 0;
    let match = REF_DEF_RE.exec(chunk);
    while (match !== null) {
      const label = normalizeRefLabel(match[1]);
      if (label && !all.has(label)) {
        all.add(label);
        const dest = match[2] ?? match[3] ?? '';
        if (isSafeImageDestination(dest)) {
          safe.add(label);
        }
      }
      match = REF_DEF_RE.exec(chunk);
    }
  }
  return {all, safe};
};

const emitNeutralizedBangPrefix = (bangCount: number): string => {
  if (bangCount <= 1) {
    return '';
  }
  // Turn `!![a](url)` into `\![a](url)` and `!!![a](url)` into `!\![a](url)`
  // so no remaining unescaped `!` can pair with `[` to form a new image.
  return '!'.repeat(bangCount - 2) + '\\!';
};

const sanitizeChunk = (text: string, refs: ReferenceTable): string => {
  let result = '';
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    if (ch === '\\' && i + 1 < text.length) {
      result += text.slice(i, i + 2);
      i += 2;
      continue;
    }

    if (ch === '`') {
      const runEnd = endOfBacktickRun(text, i);
      const spanEnd = findClosingBacktickRun(text, runEnd, runEnd - i);
      const end = spanEnd === -1 ? runEnd : spanEnd;
      result += text.slice(i, end);
      i = end;
      continue;
    }

    if (ch === '!') {
      let bangEnd = i;
      while (bangEnd < text.length && text[bangEnd] === '!') {
        bangEnd++;
      }
      if (bangEnd < text.length && text[bangEnd] === '[') {
        const openBracket = bangEnd;
        const closeBracket = findClosingBracket(text, openBracket);
        if (closeBracket !== -1) {
          const bangCount = bangEnd - i;
          const rawAlt = text.slice(openBracket + 1, closeBracket);
          const sanitizedAlt = rawAlt.includes('![')
            ? sanitizeChunk(rawAlt, refs)
            : rawAlt;
          const afterBracket = closeBracket + 1;

          // Inline image: ![alt](destination "title")
          if (text[afterBracket] === '(') {
            const parsed = parseInlineDestination(text, afterBracket);
            if (parsed !== null) {
              const tail = text.slice(afterBracket, parsed.closeParen + 1);
              if (isSafeImageDestination(parsed.dest)) {
                result += `${'!'.repeat(bangCount)}[${sanitizedAlt}]${tail}`;
              } else {
                result += `${emitNeutralizedBangPrefix(bangCount)}[${sanitizedAlt}]${tail}`;
              }
              i = parsed.closeParen + 1;
              continue;
            }
          }

          // Full or collapsed reference image: ![alt][ref] or ![alt][]
          if (text[afterBracket] === '[') {
            const refClose = findClosingBracket(text, afterBracket);
            if (refClose !== -1) {
              const rawRef = text.slice(afterBracket + 1, refClose);
              const label = normalizeRefLabel(rawRef || rawAlt);
              const refTail = text.slice(afterBracket, refClose + 1);
              if (refs.safe.has(label)) {
                result += `${'!'.repeat(bangCount)}[${sanitizedAlt}]${refTail}`;
              } else {
                result += `${emitNeutralizedBangPrefix(bangCount)}[${sanitizedAlt}]${refTail}`;
              }
              i = refClose + 1;
              continue;
            }
          }

          // Shortcut reference image: ![ref] (only when defined as a reference)
          const shortcutLabel = normalizeRefLabel(rawAlt);
          if (refs.all.has(shortcutLabel) && !refs.safe.has(shortcutLabel)) {
            result += `${emitNeutralizedBangPrefix(bangCount)}[${sanitizedAlt}]`;
            i = afterBracket;
            continue;
          }
        }
      }

      result += text.slice(i, bangEnd);
      i = bangEnd;
      continue;
    }

    result += ch;
    i++;
  }

  return result;
};

/**
 * Neutralizes remote/non-data Markdown images outside code spans and fenced
 * code blocks so model output cannot trigger automatic network requests on
 * render (indirect prompt-injection exfiltration).
 */
export const stripRemoteMarkdownImages = (markdown: string): string => {
  if (!markdown.includes('![')) {
    return markdown;
  }

  interface Segment {
    fenced: boolean;
    text: string;
  }

  const segments: Segment[] = [];
  let fence: Fence | undefined;
  let currentLines: string[] = [];
  let currentFenced = false;

  const flush = () => {
    if (currentLines.length > 0) {
      segments.push({fenced: currentFenced, text: currentLines.join('\n')});
      currentLines = [];
    }
  };

  for (const line of markdown.split('\n')) {
    if (fence) {
      currentLines.push(line);
      if (closesFence(line, fence)) {
        fence = undefined;
        flush();
        currentFenced = false;
      }
      continue;
    }
    const opened = openingFence(line);
    if (opened) {
      flush();
      fence = opened;
      currentFenced = true;
      currentLines.push(line);
      continue;
    }
    currentLines.push(line);
  }
  flush();

  const refs = collectReferenceDefinitions(
    segments.filter(s => !s.fenced).map(s => s.text),
  );

  return segments
    .map(seg => (seg.fenced ? seg.text : sanitizeChunk(seg.text, refs)))
    .join('\n');
};
