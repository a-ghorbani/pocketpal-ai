/** Single budgeting enforcement point for search talents — pure (no network/Keychain). */

import type {
  SearchHit,
  PageContent,
  BudgetedPage,
  PageBudgetOptions,
  PageSectionHeading,
  SearchProviderId,
  SearchBudget,
} from './types';

/** ~4 chars per token (rough heuristic). */
const CHARS_PER_TOKEN = 4;

/** Baseline per-page token budget when active model n_ctx is small or unknown. */
export const DEFAULT_PAGE_TOKEN_CEILING = 1200;
/** Upper bound for a single read_url call so huge models don't ingest unbounded pages at once. */
export const MAX_PAGE_TOKEN_CEILING = 8000;
/** Allocate up to 25% of the active model's context window to one page read. */
const PAGE_CONTEXT_FRACTION = 0.25;

/**
 * Derive a per-call page token budget from the active model's context window.
 * Keeps small-context local models at `fallbackCeiling` (1200 tokens / ~4800 chars)
 * while letting larger-context models read substantially more of an article in one call.
 */
export const computePageTokenBudget = (
  contextTokens?: number,
  fallbackCeiling: number = DEFAULT_PAGE_TOKEN_CEILING,
): number => {
  if (
    typeof contextTokens !== 'number' ||
    !Number.isFinite(contextTokens) ||
    contextTokens <= 0
  ) {
    return fallbackCeiling;
  }
  const scaled = Math.floor(contextTokens * PAGE_CONTEXT_FRACTION);
  return Math.min(MAX_PAGE_TOKEN_CEILING, Math.max(fallbackCeiling, scaled));
};

export const estimateTokens = (text: string): number =>
  Math.ceil(text.length / CHARS_PER_TOKEN);

export const URL_PATTERN = /https?:\/\/[^\s"'<>\]}]+/gi;
const URL_OR_MARKUP = new RegExp(`(${URL_PATTERN.source})|[*_\`#>~]+`, 'gi');

const stripTrailingEmphasis = (url: string): string => {
  let end = url.length;
  while (end > 0 && '.,;:!?)'.includes(url[end - 1])) {
    end--;
  }
  let start = end;
  while (start > 0 && '*_`~'.includes(url[start - 1])) {
    start--;
  }
  return start < end ? url.slice(0, start) + ' ' + url.slice(end) : url;
};

const toPlainText = (raw: string): string =>
  raw
    .replace(/<[^>]*>/g, ' ') // HTML tags
    .replace(/!\[[^\]]*]\([^)]*\)/g, ' ') // markdown images
    .replace(/\[([^\]]*)]\([^)]*\)/g, '$1') // markdown links → label
    .replace(URL_OR_MARKUP, (_match, url?: string) =>
      url ? stripTrailingEmphasis(url) : ' ',
    ) // markdown emphasis / heading markers, URL spans kept
    .replace(/\s+/g, ' ')
    .trim();

/** Drop a trailing unpaired high surrogate so a slice never splits an emoji. */
const stripTrailingHighSurrogate = (text: string): string => {
  const last = text.charCodeAt(text.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) {
    return text.slice(0, -1);
  }
  return text;
};

/** Word-boundary cut; for space-less scripts (CJK/Thai) falls back to a char
 *  boundary, never splitting a surrogate pair. */
const truncateOnWordBoundary = (text: string, maxChars: number): string => {
  if (maxChars <= 0) {
    return '';
  }
  if (text.length <= maxChars) {
    return text;
  }
  const slice = text.slice(0, maxChars);
  const lastSpace = slice.lastIndexOf(' ');
  const cut =
    lastSpace > 0
      ? slice.slice(0, lastSpace)
      : stripTrailingHighSurrogate(slice);
  return `${cut.trimEnd()}…`;
};

// Per-field caps so no single provider-controlled field (title/URL) can blow
// the token ceiling; a clamped legit hit always fits. URLs are dropped rather
// than truncated — a cut URL would be uncopyable for read_url.
const TITLE_MAX_CHARS = 200;
const URL_MAX_CHARS = 2048;

const MAX_SECTION_HEADINGS = 24;
const MAX_HEADING_RAW_CHARS = 120;
const MAX_HEADING_LABEL_CHARS = 80;
const WORD_SNAP_LOOKBACK_CHARS = 40;
const MAX_TERM_HITS_PER_WINDOW = 10;

const MD_HEADING_RE = /^[ \t]{0,3}#{1,6}[ \t]+([^\n]+)$/gm;
const HTML_HEADING_RE = /<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/gi;

const snapStartToWordBoundary = (
  text: string,
  requestedStart: number,
  minStart: number = 0,
): number => {
  if (requestedStart <= minStart) {
    return Math.max(0, minStart);
  }
  if (requestedStart >= text.length) {
    return text.length;
  }
  let pos = requestedStart;
  // Never land on a trailing UTF-16 low surrogate.
  const code = text.charCodeAt(pos);
  if (code >= 0xdc00 && code <= 0xdfff && pos + 1 <= text.length) {
    pos += 1;
  }
  if (pos <= minStart || pos >= text.length) {
    return pos;
  }
  if (text[pos - 1] === ' ') {
    return pos;
  }
  if (text[pos] === ' ') {
    while (pos < text.length && text[pos] === ' ') {
      pos += 1;
    }
    return pos;
  }
  const prevSpace = text.lastIndexOf(' ', pos);
  if (prevSpace >= minStart && pos - prevSpace <= WORD_SNAP_LOOKBACK_CHARS) {
    return prevSpace + 1;
  }
  return pos;
};

/**
 * Extract markdown/HTML section headings before plain-text normalization strips
 * heading markers, and map each heading to its character offset in `cleanText`.
 */
const extractSectionHeadings = (
  raw: string,
  cleanText: string,
  cleanTitle?: string,
): PageSectionHeading[] | undefined => {
  if (!raw || !cleanText) {
    return undefined;
  }
  const rawHeadings: Array<{rawIndex: number; text: string}> = [];

  MD_HEADING_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MD_HEADING_RE.exec(raw)) !== null) {
    const cleaned = toPlainText(match[1].replace(/[ \t]+#+[ \t]*$/, ''));
    if (cleaned && cleaned.length <= MAX_HEADING_RAW_CHARS) {
      rawHeadings.push({rawIndex: match.index, text: cleaned});
    }
  }

  HTML_HEADING_RE.lastIndex = 0;
  while ((match = HTML_HEADING_RE.exec(raw)) !== null) {
    const cleaned = toPlainText(match[1]);
    if (cleaned && cleaned.length <= MAX_HEADING_RAW_CHARS) {
      rawHeadings.push({rawIndex: match.index, text: cleaned});
    }
  }

  if (rawHeadings.length === 0) {
    return undefined;
  }

  rawHeadings.sort((a, b) => a.rawIndex - b.rawIndex);

  const sections: PageSectionHeading[] = [];
  const lowerTitle = cleanTitle?.toLowerCase();
  let searchCursor = 0;

  for (const item of rawHeadings) {
    if (sections.length >= MAX_SECTION_HEADINGS) {
      break;
    }
    let offset = cleanText.indexOf(item.text, searchCursor);
    if (offset >= 0) {
      searchCursor = offset + item.text.length;
    } else {
      const approx = Math.min(
        cleanText.length,
        Math.round((item.rawIndex / raw.length) * cleanText.length),
      );
      offset = snapStartToWordBoundary(
        cleanText,
        Math.max(searchCursor, approx),
        searchCursor,
      );
    }

    if (offset === 0 && lowerTitle && item.text.toLowerCase() === lowerTitle) {
      continue;
    }
    if (
      sections.length > 0 &&
      sections[sections.length - 1].offset === offset
    ) {
      continue;
    }
    sections.push({
      title: truncateOnWordBoundary(item.text, MAX_HEADING_LABEL_CHARS),
      offset,
    });
  }

  return sections.length > 0 ? sections : undefined;
};

/**
 * Locate the best starting offset for a section/keyword query inside `cleanText`.
 * Checks extracted section headings first so section titles jump directly to the
 * section rather than an earlier table-of-contents mention, then falls back to
 * exact phrase match and multi-term keyword-density scoring.
 */
const findQueryMatchOffset = (
  cleanText: string,
  rawQuery: string,
  searchStart: number,
  maxChars: number,
  sections?: PageSectionHeading[],
): number | null => {
  const q = rawQuery.toLowerCase();
  if (!q || searchStart >= cleanText.length) {
    return null;
  }

  const withLeadIn = (pos: number): number => {
    const leadIn = Math.min(200, Math.floor(maxChars * 0.1));
    return snapStartToWordBoundary(
      cleanText,
      Math.max(searchStart, pos - leadIn),
      searchStart,
    );
  };

  // 1. Exact or substring heading match (preferring exact title match).
  if (sections && sections.length > 0) {
    let substringHeading: PageSectionHeading | undefined;
    for (const section of sections) {
      if (section.offset < searchStart) {
        continue;
      }
      const lowerHeading = section.title.toLowerCase();
      if (lowerHeading === q) {
        return section.offset;
      }
      if (!substringHeading && lowerHeading.includes(q)) {
        substringHeading = section;
      }
    }
    if (substringHeading) {
      return substringHeading.offset;
    }
  }

  const lower = cleanText.toLowerCase();

  // 2. Exact phrase match in body text.
  const exactIdx = lower.indexOf(q, searchStart);
  if (exactIdx >= 0) {
    return withLeadIn(exactIdx);
  }

  // 3. Multi-term keyword matching (headings first, then sliding body windows).
  const rawTokens = q.split(/\s+/).filter(Boolean);
  const longTokens = rawTokens.filter(t => t.length >= 2);
  const terms = Array.from(
    new Set(longTokens.length > 0 ? longTokens : rawTokens),
  );
  if (terms.length === 0) {
    return null;
  }

  if (sections && sections.length > 0) {
    const minHeadingTerms = Math.min(2, terms.length);
    let bestHeading: PageSectionHeading | undefined;
    let bestHeadingHits = 0;
    for (const section of sections) {
      if (section.offset < searchStart) {
        continue;
      }
      const lowerHeading = section.title.toLowerCase();
      let hits = 0;
      for (const term of terms) {
        if (lowerHeading.includes(term)) {
          hits += 1;
        }
      }
      if (hits >= minHeadingTerms && hits > bestHeadingHits) {
        bestHeadingHits = hits;
        bestHeading = section;
      }
    }
    if (bestHeading) {
      return bestHeading.offset;
    }
  }

  const windowSize = Math.max(1, maxChars);
  const step = Math.max(200, Math.floor(windowSize / 4));
  let bestScore = 0;
  let bestEarliest = -1;

  for (let wStart = searchStart; wStart < lower.length; wStart += step) {
    const wEnd = Math.min(lower.length, wStart + windowSize);
    let distinct = 0;
    let total = 0;
    let earliest = -1;

    for (const term of terms) {
      let pos = lower.indexOf(term, wStart);
      if (pos !== -1 && pos < wEnd) {
        distinct += 1;
        if (earliest === -1 || pos < earliest) {
          earliest = pos;
        }
        let hits = 0;
        while (pos !== -1 && pos < wEnd && hits < MAX_TERM_HITS_PER_WINDOW) {
          hits += 1;
          pos = lower.indexOf(term, pos + term.length);
        }
        total += hits;
      }
    }

    const score = distinct * 1000 + total;
    if (score > bestScore && earliest >= 0) {
      bestScore = score;
      bestEarliest = earliest;
    }

    if (wEnd >= lower.length) {
      break;
    }
  }

  return bestEarliest >= 0 ? withLeadIn(bestEarliest) : null;
};

/**
 * `renderHit` must be the exact renderer fed to the model: the token ceiling is
 * charged against rendered text (markup/indentation count).
 */
export const budgetHits = (
  hits: SearchHit[],
  budget: SearchBudget,
  renderHit: (hit: SearchHit) => string,
): SearchHit[] => {
  const capped = hits
    .filter(hit => hit.url.length <= URL_MAX_CHARS)
    .slice(0, Math.max(0, budget.maxResults));

  const cleaned: SearchHit[] = capped.map(hit => ({
    title: truncateOnWordBoundary(toPlainText(hit.title), TITLE_MAX_CHARS),
    url: hit.url,
    snippet: truncateOnWordBoundary(
      toPlainText(hit.snippet),
      budget.perSnippetChars,
    ),
    ...(hit.publishedAt ? {publishedAt: hit.publishedAt} : {}),
  }));

  const out: SearchHit[] = [];
  let usedTokens = 0;
  for (const hit of cleaned) {
    const hitTokens = estimateTokens(renderHit(hit));
    if (usedTokens + hitTokens > budget.tokenCeiling) {
      break; // drop hits whole (even the first) — never truncate mid-fact
    }
    out.push(hit);
    usedTokens += hitTokens;
  }
  return out;
};

export const budgetPage = (
  page: PageContent,
  tokenCeiling: number,
  options?: PageBudgetOptions,
): BudgetedPage => {
  const cleanTitle = page.title
    ? truncateOnWordBoundary(toPlainText(page.title), TITLE_MAX_CHARS)
    : undefined;
  const fullText = toPlainText(page.text);
  const totalChars = fullText.length;
  const maxChars = Math.max(0, tokenCeiling) * CHARS_PER_TOKEN;
  const sections = extractSectionHeadings(page.text, fullText, cleanTitle);

  const requestedOffset =
    typeof options?.offset === 'number' && Number.isFinite(options.offset)
      ? Math.max(0, Math.floor(options.offset))
      : 0;
  const rawQuery =
    typeof options?.query === 'string' ? toPlainText(options.query) : '';

  const base = {
    url: page.url,
    // Clamp the provider-controlled title like search hits do, so no single
    // untrusted field can blow the page's rendered size.
    ...(cleanTitle ? {title: cleanTitle} : {}),
    ...(sections ? {sections} : {}),
  };

  if (totalChars === 0 || maxChars === 0) {
    return {
      ...base,
      text: '',
      totalChars,
      startChar: 0,
      endChar: 0,
      truncated: totalChars > 0,
      ...(rawQuery ? {queryMatched: false} : {}),
    };
  }

  let startChar = requestedOffset;
  let queryMatched: boolean | undefined;

  if (rawQuery) {
    const matchedOffset = findQueryMatchOffset(
      fullText,
      rawQuery,
      Math.min(requestedOffset, totalChars),
      maxChars,
      sections,
    );
    if (matchedOffset !== null) {
      startChar = matchedOffset;
      queryMatched = true;
    } else {
      queryMatched = false;
    }
  }

  if (startChar >= totalChars) {
    return {
      ...base,
      text: '',
      totalChars,
      startChar: totalChars,
      endChar: totalChars,
      truncated: true,
      ...(queryMatched !== undefined ? {queryMatched} : {}),
    };
  }

  startChar = snapStartToWordBoundary(fullText, startChar, 0);

  const remaining = fullText.slice(startChar);
  let chunk: string;
  let endChar: number;
  let nextOffset: number | undefined;

  if (remaining.length <= maxChars) {
    chunk = remaining;
    endChar = totalChars;
  } else {
    const slice = remaining.slice(0, maxChars);
    const lastSpace = slice.lastIndexOf(' ');
    let cut =
      lastSpace > 0
        ? slice.slice(0, lastSpace)
        : stripTrailingHighSurrogate(slice);
    // Guarantee forward progress even if maxChars=1 hits a surrogate pair.
    if (cut.length === 0 && remaining.length > 0) {
      const firstCode = remaining.charCodeAt(0);
      cut =
        firstCode >= 0xd800 && firstCode <= 0xdbff && remaining.length >= 2
          ? remaining.slice(0, 2)
          : remaining.slice(0, 1);
    }
    const trimmedCut = cut.trimEnd();
    chunk = `${trimmedCut}…`;
    endChar = startChar + trimmedCut.length;

    let next = endChar;
    while (next < totalChars && fullText[next] === ' ') {
      next += 1;
    }
    if (next > startChar && next < totalChars) {
      nextOffset = next;
    }
  }

  const text = startChar > 0 ? `… ${chunk}` : chunk;
  const truncated = startChar > 0 || endChar < totalChars;

  return {
    ...base,
    text,
    totalChars,
    startChar,
    endChar,
    truncated,
    ...(nextOffset !== undefined ? {nextOffset} : {}),
    ...(queryMatched !== undefined ? {queryMatched} : {}),
  };
};

/**
 * The BYOK key is deliberately NOT part of the cache key — a secret must never
 * land in a key; invalidation on key change is explicit (`resetSearchCache`).
 */
const MAX_CACHE_ENTRIES = 50;
const searchCache = new Map<string, SearchHit[]>();
let cacheEpoch = 0;

export const getSearchCacheEpoch = (): number => cacheEpoch;

export const cacheKey = (
  providerId: SearchProviderId,
  query: string,
  maxResults: number,
): string => `${providerId}::${maxResults}::${query}`;

export const getCachedHits = (
  providerId: SearchProviderId,
  query: string,
  maxResults: number,
): SearchHit[] | undefined =>
  searchCache.get(cacheKey(providerId, query, maxResults));

export const setCachedHits = (
  providerId: SearchProviderId,
  query: string,
  maxResults: number,
  hits: SearchHit[],
): void => {
  const key = cacheKey(providerId, query, maxResults);
  // Re-insert moves the key to newest so eviction stays LRU-ish on overwrite.
  searchCache.delete(key);
  searchCache.set(key, hits);
  if (searchCache.size > MAX_CACHE_ENTRIES) {
    const oldest = searchCache.keys().next().value;
    if (oldest !== undefined) {
      searchCache.delete(oldest);
    }
  }
};

export const resetSearchCache = (): void => {
  searchCache.clear();
  cacheEpoch += 1;
};
