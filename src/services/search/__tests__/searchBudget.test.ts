import {
  budgetHits,
  budgetPage,
  computePageTokenBudget,
  DEFAULT_PAGE_TOKEN_CEILING,
  MAX_PAGE_TOKEN_CEILING,
  estimateTokens,
  getCachedHits,
  setCachedHits,
  resetSearchCache,
  getSearchCacheEpoch,
} from '../searchBudget';
import type {SearchHit, SearchBudget} from '../types';

const hit = (overrides: Partial<SearchHit> = {}): SearchHit => ({
  title: 'Title',
  url: 'https://example.com/a',
  snippet: 'A short snippet.',
  ...overrides,
});

const budget = (overrides: Partial<SearchBudget> = {}): SearchBudget => ({
  maxResults: 3,
  perSnippetChars: 280,
  tokenCeiling: 1000,
  ...overrides,
});

/** Mirrors the markdown bullet the web_search engine sends to the model. */
const renderHit = (h: SearchHit): string => {
  const date = h.publishedAt ? ` *(${h.publishedAt})*` : '';
  const lines = [`- **${h.title || h.url}**${date}`];
  if (h.snippet) {
    lines.push(`  ${h.snippet}`);
  }
  lines.push(`  <${h.url}>`);
  return lines.join('\n');
};

describe('budgetHits', () => {
  it('caps result count to maxResults', () => {
    const hits = [hit(), hit(), hit(), hit(), hit()];
    const out = budgetHits(hits, budget({maxResults: 2}), renderHit);
    expect(out).toHaveLength(2);
  });

  it('strips markup to plain text but keeps the url verbatim', () => {
    const out = budgetHits(
      [
        hit({
          title: '<b>Bold</b> title',
          snippet: 'See <a href="x">**docs**</a> here',
          url: 'https://example.com/keep?q=1',
        }),
      ],
      budget(),
      renderHit,
    );
    expect(out[0].title).toBe('Bold title');
    expect(out[0].snippet).toBe('See docs here');
    expect(out[0].url).toBe('https://example.com/keep?q=1');
  });

  it('truncates snippet on a word boundary, never mid-word', () => {
    const out = budgetHits(
      [hit({snippet: 'alpha beta gamma delta epsilon'})],
      budget({perSnippetChars: 14}),
      renderHit,
    );
    // 'alpha beta gam' would be the raw 14-char slice; word boundary backs up.
    expect(out[0].snippet).toBe('alpha beta…');
    expect(out[0].snippet).not.toContain('gam ');
  });

  it('drops trailing hits whole past the token ceiling, never mid-fact', () => {
    const big = 'word '.repeat(100).trim(); // ~500 chars ≈ 125 tokens
    const hits = [
      hit({snippet: big, url: 'https://example.com/1'}),
      hit({snippet: big, url: 'https://example.com/2'}),
      hit({snippet: big, url: 'https://example.com/3'}),
    ];
    const out = budgetHits(
      hits,
      budget({maxResults: 3, perSnippetChars: 600, tokenCeiling: 160}),
      renderHit,
    );
    expect(out).toHaveLength(1);
    expect(out[0].snippet).toBe(big);
  });

  it('charges the ceiling against the rendered menu, not the raw fields', () => {
    // Raw fields ~13 tokens/hit but ~15 once rendered; a ceiling of 27 admits
    // both on the raw estimate, overflowing what the model is actually sent.
    const snippet = 'a'.repeat(30);
    const hits = [
      hit({title: 'T', url: 'https://e.com/1', snippet}),
      hit({title: 'T', url: 'https://e.com/2', snippet}),
    ];
    const out = budgetHits(
      hits,
      budget({maxResults: 3, tokenCeiling: 27}),
      renderHit,
    );

    expect(out).toHaveLength(1);
    const renderedTokens = out.reduce(
      (sum, h) => sum + estimateTokens(renderHit(h)),
      0,
    );
    expect(renderedTokens).toBeLessThanOrEqual(27);
  });

  it('drops even the first hit when it exceeds the ceiling (hostile-payload guard)', () => {
    const big = 'word '.repeat(200).trim();
    const out = budgetHits(
      [hit({snippet: big})],
      budget({perSnippetChars: 2000, tokenCeiling: 1}),
      renderHit,
    );
    expect(out).toHaveLength(0);
  });

  it('clamps an oversized provider title so one field cannot blow the ceiling', () => {
    const hugeTitle = 'word '.repeat(1000).trim();
    const out = budgetHits([hit({title: hugeTitle})], budget(), renderHit);
    expect(out).toHaveLength(1);
    expect(out[0].title.length).toBeLessThanOrEqual(201); // cap + ellipsis
  });

  it('drops a hit with an absurdly long URL instead of truncating it', () => {
    const hugeUrl = `https://example.com/${'x'.repeat(5000)}`;
    const out = budgetHits(
      [hit({url: hugeUrl}), hit({url: 'https://example.com/ok'})],
      budget(),
      renderHit,
    );
    expect(out).toHaveLength(1);
    expect(out[0].url).toBe('https://example.com/ok');
  });

  it('preserves publishedAt when present and keeps url on empty snippet', () => {
    const out = budgetHits(
      [hit({snippet: '', publishedAt: '2026-01-01'})],
      budget(),
      renderHit,
    );
    expect(out[0].snippet).toBe('');
    expect(out[0].url).toBe('https://example.com/a');
    expect(out[0].publishedAt).toBe('2026-01-01');
  });

  it('truncates space-less CJK without emitting a lone surrogate', () => {
    // No spaces (CJK) so the cut falls back to the char-boundary branch. The
    // emoji at the cut must not be split into a lone high surrogate.
    const snippet = '中文内容😀中文内容';
    const out = budgetHits(
      [hit({snippet})],
      budget({perSnippetChars: 5}),
      renderHit,
    );
    const truncated = out[0].snippet;
    const beforeEllipsis = truncated.replace(/…$/, '');
    const lastCode = beforeEllipsis.charCodeAt(beforeEllipsis.length - 1);
    expect(lastCode >= 0xd800 && lastCode <= 0xdbff).toBe(false);
    expect(truncated.endsWith('…')).toBe(true);
  });
});

describe('budgetPage', () => {
  it('keeps leading content and drops the tail on a word boundary', () => {
    const page = {
      url: 'https://example.com/article',
      title: '<h1>Hi</h1>',
      text: 'one two three four five six seven eight nine ten',
    };
    const out = budgetPage(page, 2); // 2 tokens ≈ 8 chars
    expect(out.title).toBe('Hi');
    expect(out.url).toBe(page.url);
    expect(out.text.startsWith('one')).toBe(true);
    expect(out.text.endsWith('…')).toBe(true);
    expect(out.text).not.toContain('ten');
  });

  it('returns full text when it fits the ceiling', () => {
    const page = {url: 'https://example.com/a', text: 'short body'};
    const out = budgetPage(page, 1000);
    expect(out.text).toBe('short body');
  });

  it('clamps a provider-controlled over-long title', () => {
    const page = {
      url: 'https://example.com/a',
      title: 'word '.repeat(100), // 500 chars, well over the title cap
      text: 'body',
    };
    const out = budgetPage(page, 1000);
    expect(out.title!.length).toBeLessThanOrEqual(201); // cap + ellipsis
    expect(out.title!.endsWith('…')).toBe(true);
  });

  it.each([
    'https://en.wikipedia.org/wiki/Python_(programming_language)',
    'https://a.com/x#frag',
    'https://a.com/~u/p*q',
    'https://a.com/x_.html',
  ])('keeps a written-out URL intact (%s)', url => {
    const out = budgetPage(
      {url: 'https://p.com/', text: `see ${url} now`},
      1000,
    );
    expect(out.text).toBe(`see ${url} now`);
  });

  it.each([
    ['**https://ex.org/a_b~c**', 'https://ex.org/a_b~c'],
    ['_https://a.com/x_', 'https://a.com/x'],
    ['`https://a.com/y`', 'https://a.com/y'],
    ['~~https://a.com/z~~', 'https://a.com/z'],
    ['See `https://a.com/x_y`.', 'See https://a.com/x_y .'],
    ['**https://a.com/a**, then', 'https://a.com/a , then'],
    ['(_https://a.com/b_)', '( https://a.com/b )'],
  ])('strips emphasis closers around a URL (%s)', (text, expected) => {
    const out = budgetPage({url: 'https://p.com/', text}, 1000);
    expect(out.text).toBe(expected);
  });

  it.each([
    [
      '# Heading **bold** and _it_ ~~gone~~ `code`',
      'Heading bold and it gone code',
    ],
    ['# h *e* _u_ > q', 'h e u q'],
  ])(
    'strips heading and emphasis markers outside URLs (%s)',
    (text, expected) => {
      const out = budgetPage({url: 'https://p.com/', text}, 1000);
      expect(out.text).toBe(expected);
    },
  );

  it('handles a long emphasis run inside a URL', () => {
    const run = '*'.repeat(20000);
    const inner = `https://a.com/${run}x`;
    const closing = `https://a.com/x${run}.`;
    expect(budgetPage({url: 'https://p.com/', text: inner}, 10000).text).toBe(
      inner,
    );
    expect(budgetPage({url: 'https://p.com/', text: closing}, 10000).text).toBe(
      'https://a.com/x .',
    );
  });

  it('keeps a URL inside a search snippet intact', () => {
    const out = budgetHits(
      [hit({snippet: 'see **https://a.com/x_y**'})],
      budget(),
      renderHit,
    );
    expect(out[0].snippet).toBe('see https://a.com/x_y');
  });
});

describe('in-session cache', () => {
  beforeEach(() => resetSearchCache());

  it('returns undefined on a miss', () => {
    expect(getCachedHits('tavily', 'q', 3)).toBeUndefined();
  });

  it('returns cached hits on a hit keyed by provider+query+maxResults', () => {
    const hits = [hit()];
    setCachedHits('tavily', 'mars', 3, hits);
    expect(getCachedHits('tavily', 'mars', 3)).toBe(hits);
    expect(getCachedHits('brave', 'mars', 3)).toBeUndefined();
    expect(getCachedHits('tavily', 'moon', 3)).toBeUndefined();
    expect(getCachedHits('tavily', 'mars', 5)).toBeUndefined();
  });

  it('resetSearchCache clears entries', () => {
    setCachedHits('tavily', 'q', 3, [hit()]);
    resetSearchCache();
    expect(getCachedHits('tavily', 'q', 3)).toBeUndefined();
  });

  it('evicts the oldest entry once the cap is exceeded', () => {
    // Cap is 50; the 51st distinct key evicts the oldest.
    for (let i = 0; i < 51; i++) {
      setCachedHits('tavily', `q${i}`, 3, [hit()]);
    }
    expect(getCachedHits('tavily', 'q0', 3)).toBeUndefined();
    expect(getCachedHits('tavily', 'q50', 3)).toBeDefined();
  });

  it('increments cache epoch on resetSearchCache', () => {
    const before = getSearchCacheEpoch();
    resetSearchCache();
    expect(getSearchCacheEpoch()).toBe(before + 1);
  });
});

describe('computePageTokenBudget', () => {
  it('falls back to the default ceiling when contextTokens is absent or invalid', () => {
    expect(computePageTokenBudget(undefined)).toBe(DEFAULT_PAGE_TOKEN_CEILING);
    expect(computePageTokenBudget(0)).toBe(DEFAULT_PAGE_TOKEN_CEILING);
    expect(computePageTokenBudget(-1024)).toBe(DEFAULT_PAGE_TOKEN_CEILING);
    expect(computePageTokenBudget(NaN)).toBe(DEFAULT_PAGE_TOKEN_CEILING);
  });

  it('keeps small-context local models at the floor ceiling', () => {
    expect(computePageTokenBudget(2048)).toBe(DEFAULT_PAGE_TOKEN_CEILING);
    expect(computePageTokenBudget(4096)).toBe(DEFAULT_PAGE_TOKEN_CEILING);
  });

  it('scales up to 25% of larger context windows and caps at MAX_PAGE_TOKEN_CEILING', () => {
    expect(computePageTokenBudget(8192)).toBe(2048);
    expect(computePageTokenBudget(16384)).toBe(4096);
    expect(computePageTokenBudget(32768)).toBe(MAX_PAGE_TOKEN_CEILING);
    expect(computePageTokenBudget(131072)).toBe(MAX_PAGE_TOKEN_CEILING);
  });
});

describe('budgetPage pagination, sections, and query targeting', () => {
  const makeLongArticle = () => {
    const intro =
      '# Could a Large Language Model Be Conscious?\n\n' +
      'This essay surveys consciousness theories and later examines World Models and Self Models in detail.\n\n' +
      '## Historical Background\n\n' +
      'Philosophers and cognitive scientists have debated machine consciousness for decades. '.repeat(
        140,
      ) +
      '\n\n## Computational Functionalism\n\n' +
      'Functionalism holds that mental states are defined by their causal roles rather than substrate. '.repeat(
        140,
      ) +
      '\n\n## World Models and Self Models\n\n' +
      'A system capable of rich internal world modeling and recursive self modeling may exhibit structural indicators of phenomenal awareness. '.repeat(
        40,
      ) +
      '\n\n## Conclusion\n\n' +
      'Careful empirical evaluation remains essential as language models advance. '.repeat(
        30,
      );
    return {
      url: 'https://www.bostonreview.net/articles/could-a-large-language-model-be-conscious/',
      title: 'Could a Large Language Model Be Conscious?',
      text: intro,
    };
  };

  it('reports accurate range metadata and paginates sequentially across a >30,000-char article', () => {
    const article = makeLongArticle();
    const first = budgetPage(article, 1200);
    expect(first.totalChars).toBeGreaterThan(30000);
    expect(first.startChar).toBe(0);
    expect(first.endChar).toBeLessThanOrEqual(4800);
    expect(first.truncated).toBe(true);
    expect(first.nextOffset).toBeGreaterThan(0);

    // Walk every chunk via nextOffset until end of article.
    let current = first;
    let chunks = 1;
    let sawWorldModelsBody = current.text.includes('recursive self modeling');
    while (current.nextOffset !== undefined) {
      const prevStart = current.startChar;
      current = budgetPage(article, 1200, {offset: current.nextOffset});
      expect(current.startChar).toBeGreaterThan(prevStart);
      expect(current.text.startsWith('… ')).toBe(true);
      if (current.text.includes('recursive self modeling')) {
        sawWorldModelsBody = true;
      }
      chunks += 1;
      expect(chunks).toBeLessThan(20);
    }

    expect(sawWorldModelsBody).toBe(true);
    expect(current.endChar).toBe(first.totalChars);
    expect(current.nextOffset).toBeUndefined();
    expect(current.text).toContain('Careful empirical evaluation');
  });

  it('extracts markdown and HTML section headings with offsets and skips duplicate title at offset 0', () => {
    const article = makeLongArticle();
    const out = budgetPage(article, 1200);
    expect(out.sections).toBeDefined();
    const titles = out.sections!.map(s => s.title);
    expect(titles).not.toContain('Could a Large Language Model Be Conscious?');
    expect(titles).toEqual([
      'Historical Background',
      'Computational Functionalism',
      'World Models and Self Models',
      'Conclusion',
    ]);
    const wm = out.sections!.find(
      s => s.title === 'World Models and Self Models',
    )!;
    expect(wm.offset).toBeGreaterThan(24000);

    // Jumping directly to the extracted heading offset yields the section body.
    const jumped = budgetPage(article, 1200, {offset: wm.offset});
    expect(jumped.text).toContain('World Models and Self Models');
    expect(jumped.text).toContain('recursive self modeling');
  });

  it('extracts HTML headings too', () => {
    const htmlPage = {
      url: 'https://example.com/html',
      text:
        '<h2>First Section</h2><p>' +
        'alpha '.repeat(1200) +
        '</p><h3>Target Section</h3><p>unique target finding here</p>',
    };
    const out = budgetPage(htmlPage, 500);
    expect(out.sections?.map(s => s.title)).toEqual([
      'First Section',
      'Target Section',
    ]);
  });

  it('prefers the matching section heading over an earlier intro mention when querying by section title', () => {
    const article = makeLongArticle();
    // Note: intro mentions "World Models and Self Models" near offset 0, while
    // the actual section starts past char 24,000.
    const out = budgetPage(article, 1200, {
      query: 'World Models and Self Models',
    });
    expect(out.queryMatched).toBe(true);
    expect(out.startChar).toBeGreaterThan(24000);
    expect(out.text).toContain('recursive self modeling');
  });

  it('locates a body passage via multi-term keyword scoring when not a heading', () => {
    const article = makeLongArticle();
    const out = budgetPage(article, 1200, {
      query: 'phenomenal awareness recursive modeling',
    });
    expect(out.queryMatched).toBe(true);
    expect(out.startChar).toBeGreaterThan(24000);
    expect(out.text).toContain('phenomenal awareness');
  });

  it('reports queryMatched=false and falls back to offset when query is not found', () => {
    const article = makeLongArticle();
    const out = budgetPage(article, 1200, {query: 'quantum photosynthesis'});
    expect(out.queryMatched).toBe(false);
    expect(out.startChar).toBe(0);
    expect(out.truncated).toBe(true);
  });

  it('returns empty text with truncated=true when offset is past the end of the page', () => {
    const out = budgetPage(
      {url: 'https://example.com/a', text: 'short body'},
      100,
      {offset: 999},
    );
    expect(out.text).toBe('');
    expect(out.totalChars).toBe(10);
    expect(out.startChar).toBe(10);
    expect(out.endChar).toBe(10);
    expect(out.truncated).toBe(true);
  });

  it('does not split a UTF-16 surrogate pair when offset lands mid-emoji', () => {
    const text = '中文😀中文😀中文';
    // Index 3 is the low surrogate of the first '😀' (indices 2..3).
    const out = budgetPage({url: 'https://example.com/emoji', text}, 100, {
      offset: 3,
    });
    const body = out.text.replace(/^… /, '');
    const firstCode = body.charCodeAt(0);
    expect(firstCode >= 0xdc00 && firstCode <= 0xdfff).toBe(false);
  });
});
