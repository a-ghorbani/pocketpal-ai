/** Provider-agnostic search types — no provider-specific field crosses this boundary. */

export type SearchProviderId =
  | 'tavily'
  | 'brave'
  | 'exa'
  | 'firecrawl'
  | 'parallel'
  | 'you';

export interface SearchHit {
  title: string;
  /** Canonical result URL — always kept (citation + read_url target). */
  url: string;
  /** Smallest faithful body field the provider offers, as plain text. */
  snippet: string;
  /** ISO date, if provided. */
  publishedAt?: string;
}

export interface PageContent {
  url: string;
  title?: string;
  /** Plain-text page body, pre-budget. */
  text: string;
}

export interface PageSectionHeading {
  /** Plain-text section heading label. */
  title: string;
  /** 0-based character offset in the cleaned full page text. */
  offset: number;
}

export interface PageBudgetOptions {
  /** 0-based character offset in the cleaned page text to start reading from. */
  offset?: number;
  /** Section title or keyword query to locate a relevant passage in the page. */
  query?: string;
}

export interface BudgetedPage extends PageContent {
  /** Total length in characters of the cleaned page text. */
  totalChars: number;
  /** Inclusive 0-based start offset of the returned slice in the cleaned page text. */
  startChar: number;
  /** Exclusive end offset of the returned slice in the cleaned page text. */
  endChar: number;
  /** True when the returned slice does not cover the entire cleaned page text. */
  truncated: boolean;
  /** Character offset for continuing to the next chunk, when content remains after `endChar`. */
  nextOffset?: number;
  /** Present when a non-empty `query` was supplied: true if matched, false otherwise. */
  queryMatched?: boolean;
  /** Section headings detected from markdown/HTML before plain-text normalization. */
  sections?: PageSectionHeading[];
}

export interface SearchOptions {
  maxResults: number;
}

/**
 * Adapter contract: read the BYOK key lazily inside search()/read(), and throw
 * on transport/auth/timeout, and on no-key when the provider requires one;
 * never return a silent empty.
 */
export interface SearchProvider {
  readonly id: SearchProviderId;
  search(
    query: string,
    opts: SearchOptions,
    signal?: AbortSignal,
  ): Promise<SearchHit[]>;
  /** Optional native deep-read; absent → read_url uses the default reader. */
  read?(url: string, signal?: AbortSignal): Promise<PageContent>;
}

export interface SearchBudget {
  /** From settings (default 5). */
  maxResults: number;
  /** ~280 chars per snippet. */
  perSnippetChars: number;
  /** The talent's recommendedContextTokens — the result token ceiling. */
  tokenCeiling: number;
}
