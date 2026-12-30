import {
  TalentEngine,
  TalentExecuteContext,
  TalentResult,
  ToolDefinition,
} from './types';
import type {SearchAccess} from './searchAccess';
import {SEARCH_NOT_SET_UP_MESSAGE} from './searchAccess';
import type {
  BudgetedPage,
  PageContent,
  PageSectionHeading,
} from '../search/types';
import {
  budgetPage,
  computePageTokenBudget,
  DEFAULT_PAGE_TOKEN_CEILING,
  getSearchCacheEpoch,
} from '../search/searchBudget';
import {wrapUntrusted} from './untrustedContent';
import {allowReadUrls, extractUrls, matchReadUrl} from './readUrlAllowlist';

/**
 * Reject non-http(s) schemes and embedded credentials so a malicious page
 * can't steer a later read at an exfiltration target or non-web resource.
 */
const isAllowedReadUrl = (raw: string): boolean => {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  if (parsed.username || parsed.password) {
    return false;
  }
  return parsed.hostname.length > 0;
};

const MAX_PAGE_LINKS = 100;
const MAX_PAGE_CACHE_ENTRIES = 5;
const MAX_CACHED_PAGE_CHARS = 500_000;
const MAX_SECTION_OUTLINE_CHARS = 600;

const parseOffset = (raw: unknown): number | null | undefined => {
  if (raw === undefined || raw === null || raw === '') {
    return undefined;
  }
  const num =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && /^-?\d+$/.test(raw.trim())
        ? Number(raw.trim())
        : NaN;
  if (!Number.isInteger(num) || num < 0) {
    return null;
  }
  return num;
};

const formatSectionOutline = (
  sections: PageSectionHeading[],
): string | null => {
  if (sections.length === 0) {
    return null;
  }
  const items: string[] = [];
  let len = 0;
  for (const s of sections) {
    const entry = `${s.title} (offset ${s.offset})`;
    const added = items.length === 0 ? entry.length : entry.length + 2;
    if (items.length > 0 && len + added > MAX_SECTION_OUTLINE_CHARS) {
      items.push(`+${sections.length - items.length} more`);
      break;
    }
    items.push(entry);
    len += added;
  }
  return `Sections: ${items.join('; ')}`;
};

/**
 * Trusted pagination/truncation note placed outside the untrusted content
 * fence — contains only numeric offsets and static instructions, never raw
 * webpage text.
 */
const formatTruncationNote = (bounded: BudgetedPage): string | null => {
  if (!bounded.truncated && bounded.queryMatched !== false) {
    return null;
  }
  const range = `characters ${bounded.startChar}–${bounded.endChar} of ${bounded.totalChars}`;
  const prefix =
    bounded.queryMatched === false
      ? `No match found for the requested query; showing ${range}.`
      : bounded.nextOffset !== undefined
        ? `Page truncated: showing ${range}.`
        : `Showing ${range} (end of page).`;

  const guidance =
    bounded.nextOffset !== undefined
      ? `Call read_url again with offset=${bounded.nextOffset} to continue reading, or pass query="<section or keywords>" to jump to a specific passage.`
      : 'Call read_url with offset=0 or query="<section or keywords>" to read another part.';

  return `[${prefix} ${guidance}]`;
};

export class ReadUrlEngine implements TalentEngine {
  readonly name = 'read_url';
  readonly recommendedContextTokens = DEFAULT_PAGE_TOKEN_CEILING;

  private readonly pageCache = new Map<string, PageContent>();
  private pageCacheEpoch = getSearchCacheEpoch();
  private readonly inFlight = new Map<string, Promise<PageContent>>();

  constructor(private access: SearchAccess) {}

  private syncCacheEpoch(): void {
    const current = getSearchCacheEpoch();
    if (this.pageCacheEpoch !== current) {
      this.pageCache.clear();
      this.pageCacheEpoch = current;
    }
  }

  private getCachedPage(key: string): PageContent | undefined {
    this.syncCacheEpoch();
    const cached = this.pageCache.get(key);
    if (cached !== undefined) {
      // Refresh LRU recency.
      this.pageCache.delete(key);
      this.pageCache.set(key, cached);
    }
    return cached;
  }

  private setCachedPage(
    key: string,
    page: PageContent,
    epochAtFetch: number,
  ): void {
    this.syncCacheEpoch();
    if (this.pageCacheEpoch !== epochAtFetch) {
      return;
    }
    if (!page.text || page.text.length > MAX_CACHED_PAGE_CHARS) {
      return;
    }
    this.pageCache.delete(key);
    this.pageCache.set(key, page);
    if (this.pageCache.size > MAX_PAGE_CACHE_ENTRIES) {
      const oldest = this.pageCache.keys().next().value;
      if (oldest !== undefined) {
        this.pageCache.delete(oldest);
      }
    }
  }

  private resolveTokenCeiling(ctx?: TalentExecuteContext): number {
    const configured = this.access.getPageTokenBudget?.();
    if (
      typeof configured === 'number' &&
      Number.isFinite(configured) &&
      configured > 0
    ) {
      return Math.floor(configured);
    }
    return computePageTokenBudget(
      ctx?.contextTokens,
      this.recommendedContextTokens,
    );
  }

  async execute(
    args: Record<string, any>,
    ctx?: TalentExecuteContext,
  ): Promise<TalentResult> {
    const url = typeof args.url === 'string' ? args.url.trim() : '';
    if (!url) {
      return {
        type: 'error',
        summary: 'read_url: missing or empty "url" argument',
        errorMessage: 'url argument is required and must be a non-empty string',
      };
    }

    const offset = parseOffset(args.offset);
    if (offset === null) {
      const summary = 'read_url: "offset" must be a non-negative integer';
      return {type: 'error', summary, errorMessage: summary};
    }

    const query =
      typeof args.query === 'string' && args.query.trim().length > 0
        ? args.query.trim()
        : undefined;

    if (!isAllowedReadUrl(url)) {
      const summary = 'read_url: only http(s) URLs are allowed';
      return {type: 'error', summary, errorMessage: summary};
    }

    if (!this.access.canSearch()) {
      return {
        type: 'error',
        summary: `read_url: ${SEARCH_NOT_SET_UP_MESSAGE}`,
        errorMessage: SEARCH_NOT_SET_UP_MESSAGE,
      };
    }

    // Exfiltration guard: fetch the stored entry, or the canonical request on a site the user named.
    const targetUrl = matchReadUrl(url);
    if (targetUrl === null) {
      const summary =
        'read_url: this URL is not allowed. Use a page on a site the user named, or copy a URL exactly from a web_search result or a page you read with read_url; or run web_search first.';
      return {type: 'error', summary, errorMessage: summary};
    }

    const provider = this.access.getActiveProvider();
    const readerKey = provider.read ? provider.id : 'default-reader';
    const cacheKey = `${readerKey}::${targetUrl}`;

    let page: PageContent;
    let fromCache = false;
    try {
      const cached = this.getCachedPage(cacheKey);
      const shared = this.inFlight.get(cacheKey);
      if (cached) {
        page = cached;
        fromCache = true;
      } else if (shared) {
        page = await shared;
      } else {
        const epochAtFetch = getSearchCacheEpoch();
        const request = provider.read
          ? provider.read(targetUrl, ctx?.signal)
          : this.access.readWithDefaultReader(targetUrl, ctx?.signal);
        this.inFlight.set(cacheKey, request);
        try {
          page = await request;
          this.setCachedPage(cacheKey, page, epochAtFetch);
        } finally {
          this.inFlight.delete(cacheKey);
        }
      }
    } catch (e) {
      const errMsg = e instanceof Error ? e.message : String(e);
      return {
        type: 'error',
        summary: `read_url: ${errMsg}`,
        errorMessage: errMsg,
      };
    }

    const tokenCeiling = this.resolveTokenCeiling(ctx);
    const bounded =
      offset !== undefined || query !== undefined
        ? budgetPage(page, tokenCeiling, {offset, query})
        : budgetPage(page, tokenCeiling);

    if (__DEV__) {
      console.log('[read_url]', {
        url: targetUrl,
        provider: readerKey,
        fromCache,
        tokenCeiling,
        startChar: bounded.startChar,
        endChar: bounded.endChar,
        totalChars: bounded.totalChars,
        truncated: bounded.truncated,
        textLength: bounded.text.length,
      });
    }
    if (bounded.totalChars === 0) {
      const summary = `read_url: no readable content at ${targetUrl}`;
      return {type: 'error', summary, errorMessage: summary};
    }
    if (!bounded.text) {
      const summary = `read_url: offset ${offset ?? 0} is past the end of ${targetUrl} (${bounded.totalChars} characters total). Use an offset between 0 and ${bounded.totalChars - 1}, or pass query to search the page.`;
      return {type: 'error', summary, errorMessage: summary};
    }

    const links = extractUrls(bounded.text).slice(0, MAX_PAGE_LINKS);
    allowReadUrls(links);

    const headerParts = [
      bounded.title ? `${bounded.title}\n${targetUrl}` : targetUrl,
    ];
    if (bounded.truncated && bounded.sections && bounded.sections.length > 0) {
      const outline = formatSectionOutline(bounded.sections);
      if (outline) {
        headerParts.push(outline);
      }
    }
    const wrapped = wrapUntrusted(
      `${headerParts.join('\n')}\n\n${bounded.text}`,
    );
    const truncationNote = formatTruncationNote(bounded);

    return {
      type: 'text',
      summary: truncationNote ? `${wrapped}\n\n${truncationNote}` : wrapped,
      links,
    };
  }

  toToolDefinition(): ToolDefinition {
    return {
      type: 'function',
      function: {
        name: 'read_url',
        description:
          'Fetch text from one web page. Use it directly when the user names a site or gives a URL; any page on a site the user named can be read. Also use it after web_search when a snippet does not fully answer, or to follow a URL written in a page you read. On other sites, copy the URL exactly from a web_search result or a page you read; do not invent URLs. Long pages are returned in chunks with character range metadata; pass query to jump directly to a specific section or topic, or offset to read subsequent chunks.',
        parameters: {
          type: 'object',
          properties: {
            url: {
              type: 'string',
              description:
                'A page on a site the user named, or a URL copied exactly from a web_search result or a page you read.',
            },
            offset: {
              type: 'integer',
              minimum: 0,
              description:
                'Optional 0-based character offset to start reading from (use the next offset reported when a long page is truncated).',
            },
            query: {
              type: 'string',
              description:
                'Optional section title or keywords to jump directly to the most relevant passage in a long page.',
            },
          },
          required: ['url'],
        },
      },
    };
  }
}
