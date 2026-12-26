import type {
  SearchProvider,
  SearchHit,
  SearchOptions,
  PageContent,
} from '../types';
import {fetchJson, HttpError, requireKey} from './http';

const MAX_RESULTS = 20;

export const LINKUP_NO_CREDIT_MESSAGE =
  'Linkup credits used up. Add credits to your Linkup account.';
export const LINKUP_RATE_LIMIT_MESSAGE =
  'Linkup rate limit reached. Try again shortly.';

// Linkup answers 429 both when rate-limited and when out of credit.
const NO_CREDIT_CODE = 'INSUFFICIENT_FUNDS_CREDITS';
const RATE_LIMIT_CODE = 'TOO_MANY_REQUESTS';
/** Linkup reports an empty search as a 400 with this code. */
const NO_RESULT_CODE = 'SEARCH_QUERY_NO_RESULT';

/** Fixed messages from fetchJson. Any other message may quote the request or response. */
const SAFE_MESSAGES = ['cancelled', 'timed out', 'response too large'];

/** Out of credit or an unknown code won't clear in seconds; a 429 with no code is a plain rate limit. */
const isTransient429 = (code?: string): boolean =>
  code === undefined || code === RATE_LIMIT_CODE;

/** `searchResults` also allows `type: 'image'`, which has no text to show a model. */
interface LinkupResult {
  type?: string;
  name?: string;
  url?: string;
  content?: string;
  publishedAt?: string;
}

interface LinkupSearchResponse {
  results?: LinkupResult[];
}

interface LinkupFetchResponse {
  markdown?: string;
}

const asString = (value: unknown): string =>
  typeof value === 'string' ? value : '';

const toSafeError = (e: unknown): Error => {
  if (e instanceof HttpError) {
    if (e.status === 429 && e.code === NO_CREDIT_CODE) {
      return new Error(LINKUP_NO_CREDIT_MESSAGE);
    }
    if (e.status === 429 && e.code === RATE_LIMIT_CODE) {
      return new Error(LINKUP_RATE_LIMIT_MESSAGE);
    }
    // The code is upstream text: keep only the one search() acts on.
    return new HttpError(
      e.status,
      e.status === 400 && e.code === NO_RESULT_CODE
        ? NO_RESULT_CODE
        : undefined,
    );
  }
  if (e instanceof SyntaxError) {
    return new Error('unexpected response');
  }
  const message = e instanceof Error ? e.message : '';
  return new Error(
    SAFE_MESSAGES.includes(message) ? message : 'request failed',
  );
};

export class LinkupProvider implements SearchProvider {
  readonly id = 'linkup' as const;

  constructor(private getKey: () => string) {}

  async search(
    query: string,
    opts: SearchOptions,
    signal?: AbortSignal,
  ): Promise<SearchHit[]> {
    if (opts.maxResults < 1) {
      return [];
    }
    let data: LinkupSearchResponse | null;
    try {
      data = await this.post<LinkupSearchResponse | null>(
        '/search',
        {
          q: query,
          depth: 'fast',
          outputType: 'searchResults',
          includeImages: false,
          maxResults: Math.min(opts.maxResults, MAX_RESULTS),
        },
        {retryOn429: isTransient429, signal},
      );
    } catch (e) {
      if (
        e instanceof HttpError &&
        e.status === 400 &&
        e.code === NO_RESULT_CODE
      ) {
        return [];
      }
      throw e;
    }
    const results = data?.results;
    if (!Array.isArray(results)) {
      throw new Error('unexpected response');
    }
    return results
      .filter(r => r?.type === 'text' && asString(r.url))
      .map(r => ({
        title: asString(r.name),
        url: asString(r.url),
        snippet: asString(r.content),
        ...(asString(r.publishedAt) ? {publishedAt: r.publishedAt} : {}),
      }));
  }

  async read(url: string, signal?: AbortSignal): Promise<PageContent> {
    const data = await this.post<LinkupFetchResponse | null>(
      '/fetch',
      {url, mode: 'standard', renderJs: false},
      {signal},
    );
    const text = data?.markdown;
    if (typeof text !== 'string') {
      throw new Error('unexpected response');
    }
    if (!text.trim()) {
      throw new Error('no readable content');
    }
    return {url, text};
  }

  private async post<T>(
    path: string,
    body: Record<string, unknown>,
    {
      retryOn429,
      signal,
    }: {retryOn429?: (code?: string) => boolean; signal?: AbortSignal},
  ): Promise<T> {
    const key = requireKey(this.getKey(), 'Linkup');
    let data: T;
    try {
      data = await fetchJson<T>(
        `https://api.linkup.so/v1${path}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${key}`,
          },
          body: JSON.stringify(body),
          signal,
        },
        {retryOn429, readErrorCode: res => res?.error?.code},
      );
    } catch (e) {
      throw signal?.aborted ? new Error('cancelled') : toSafeError(e);
    }
    // Stop can land while the body is being read, after fetch has settled.
    if (signal?.aborted) {
      throw new Error('cancelled');
    }
    return data;
  }
}
