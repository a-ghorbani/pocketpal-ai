import type {SearchProvider, SearchProviderId, PageContent} from './types';
import {fetchText} from './providers/http';
import {TavilyProvider} from './providers/tavily';
import {BraveProvider} from './providers/brave';
import {ExaProvider} from './providers/exa';
import {FirecrawlProvider} from './providers/firecrawl';
import {ParallelProvider} from './providers/parallel';
import {YouProvider} from './providers/you';

export type {
  SearchProvider,
  SearchProviderId,
  SearchHit,
  PageContent,
  BudgetedPage,
  PageBudgetOptions,
  PageSectionHeading,
  SearchBudget,
  SearchOptions,
} from './types';
export {
  budgetHits,
  budgetPage,
  computePageTokenBudget,
  DEFAULT_PAGE_TOKEN_CEILING,
  MAX_PAGE_TOKEN_CEILING,
  getCachedHits,
  setCachedHits,
  resetSearchCache,
  getSearchCacheEpoch,
} from './searchBudget';

/** Wires each adapter to a key accessor so it reads its BYOK key lazily, without importing the store. */
export const createSearchProvider = (
  id: SearchProviderId,
  getKey: () => string,
): SearchProvider => {
  switch (id) {
    case 'tavily':
      return new TavilyProvider(getKey);
    case 'brave':
      return new BraveProvider(getKey);
    case 'exa':
      return new ExaProvider(getKey);
    case 'firecrawl':
      return new FirecrawlProvider(getKey);
    case 'parallel':
      return new ParallelProvider(getKey);
    case 'you':
      return new YouProvider(getKey);
  }
};

/** Fallback reader for providers without native read(): r.jina.ai returns clean plain text, no key. */
export const readWithDefaultReader = async (
  url: string,
  signal?: AbortSignal,
): Promise<PageContent> => {
  const text = await fetchText(`https://r.jina.ai/${encodeURI(url)}`, {
    method: 'GET',
    signal,
  });
  return {url, text};
};
