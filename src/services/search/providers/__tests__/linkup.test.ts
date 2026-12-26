import {inspect} from 'util';

import {
  abortableFetch,
  stalledBodyFetch,
} from '../../../../../jest/abortableFetch';

import {
  LinkupProvider,
  LINKUP_NO_CREDIT_MESSAGE,
  LINKUP_RATE_LIMIT_MESSAGE,
} from '../linkup';

const KEY = 'lk-secret-key';
const UPSTREAM_DETAIL = 'upstream detail';

const response = (
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) =>
  ({
    ok: status >= 200 && status < 300,
    status,
    headers: {get: (name: string) => headers[name.toLowerCase()] ?? null},
    text: () =>
      Promise.resolve(typeof body === 'string' ? body : JSON.stringify(body)),
  }) as unknown as Response;

const apiError = (
  status: number,
  code: string,
  headers?: Record<string, string>,
) =>
  response(
    status,
    {
      statusCode: status,
      error: {code, message: `${UPSTREAM_DETAIL} ${KEY}`, details: []},
    },
    headers,
  );

const mockFetch = (...responses: Response[]) => {
  const mock = jest.fn<Promise<Response>, Parameters<typeof fetch>>();
  responses.forEach(r => mock.mockResolvedValueOnce(r));
  global.fetch = mock;
  return mock;
};

const textResult = (overrides: Record<string, unknown> = {}) => ({
  type: 'text',
  name: 'Mars news',
  url: 'https://example.com/mars',
  content: 'A rover update.',
  favicon: '',
  ...overrides,
});

const messageOf = (call: Promise<unknown>) =>
  call.then(
    () => 'resolved',
    (e: Error) => e.message,
  );

const errorOf = (call: Promise<unknown>): Promise<Error> =>
  call.then(
    () => {
      throw new Error('resolved');
    },
    (e: Error) => e,
  );

/** Checks everything on the error, including its stack, cause and hidden fields. */
const expectNoLeak = (error: Error) => {
  const everything = inspect(error, {showHidden: true, depth: null});
  expect(everything).not.toContain(KEY);
  expect(everything).not.toContain(UPSTREAM_DETAIL);
};

const leakyText = `${UPSTREAM_DETAIL}: Bearer ${KEY}`;
const LEAKY_FAILURES: Array<[string, unknown]> = [
  ['an Error', new Error(leakyText)],
  ['a TypeError', new TypeError(leakyText)],
  ['an Error that starts like a safe one', new Error(`timed out ${leakyText}`)],
  [
    'an Error with extra fields',
    Object.assign(new Error('failed'), {
      code: leakyText,
      cause: new Error(leakyText),
    }),
  ],
  ['a string', leakyText],
  ['a plain object', {message: leakyText}],
];

/** Known codes, each on statuses where Linkup's meaning for it does not apply. */
const MISPLACED_CODES: Array<[number, string]> = [
  [503, 'SEARCH_QUERY_NO_RESULT'],
  [503, 'TOO_MANY_REQUESTS'],
  [503, 'INSUFFICIENT_FUNDS_CREDITS'],
  [500, 'SEARCH_QUERY_NO_RESULT'],
  [401, 'INSUFFICIENT_FUNDS_CREDITS'],
  [400, 'TOO_MANY_REQUESTS'],
  [400, 'INSUFFICIENT_FUNDS_CREDITS'],
  [429, 'SEARCH_QUERY_NO_RESULT'],
];

describe('LinkupProvider', () => {
  const provider = new LinkupProvider(() => KEY);

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('search', () => {
    const search = (signal?: AbortSignal) =>
      provider.search('mars', {maxResults: 3}, signal);

    it('posts the search body with bearer auth', async () => {
      const mock = mockFetch(response(200, {results: []}));
      await new LinkupProvider(() => ` ${KEY} `).search('mars rover', {
        maxResults: 4,
      });

      const [url, init] = mock.mock.calls[0];
      expect(url).toBe('https://api.linkup.so/v1/search');
      expect(init?.method).toBe('POST');
      expect(init?.headers).toEqual({
        'Content-Type': 'application/json',
        Authorization: `Bearer ${KEY}`,
      });
      expect(JSON.parse(init?.body as string)).toEqual({
        q: 'mars rover',
        depth: 'fast',
        outputType: 'searchResults',
        includeImages: false,
        maxResults: 4,
      });
    });

    it.each([
      [1, 1],
      [20, 20],
      [21, 20],
    ])('asks for %i results as maxResults %i', async (asked, sent) => {
      const mock = mockFetch(response(200, {results: []}));
      await provider.search('q', {maxResults: asked});
      const body = JSON.parse(mock.mock.calls[0][1]?.body as string);
      expect(body.maxResults).toBe(sent);
    });

    it('answers a zero-result request without a network call', async () => {
      const mock = mockFetch();
      await expect(provider.search('q', {maxResults: 0})).resolves.toEqual([]);
      expect(mock).not.toHaveBeenCalled();
    });

    it('normalizes text results to SearchHit[]', async () => {
      mockFetch(
        response(200, {
          results: [
            textResult({publishedAt: '2026-01-01'}),
            textResult({name: 'Undated', url: 'https://example.com/b'}),
          ],
        }),
      );
      await expect(search()).resolves.toEqual([
        {
          title: 'Mars news',
          url: 'https://example.com/mars',
          snippet: 'A rover update.',
          publishedAt: '2026-01-01',
        },
        {
          title: 'Undated',
          url: 'https://example.com/b',
          snippet: 'A rover update.',
        },
      ]);
    });

    it('keeps result URLs exactly as returned', async () => {
      const urls = [
        'https://Example.com/Path/?b=2&a=1#section',
        'https://example.com/a%20b/%E2%82%AC?q=x%2By',
        'https://example.com/wiki/Mars_(planet)',
        'https://example.com:443/trailing/',
      ];
      mockFetch(response(200, {results: urls.map(url => textResult({url}))}));
      expect((await search()).map(h => h.url)).toEqual(urls);
    });

    it('skips image, unknown and malformed results', async () => {
      mockFetch(
        response(200, {
          results: [
            {type: 'image', name: 'Pic', url: 'https://example.com/p.jpg'},
            textResult({type: 'video'}),
            null,
            'nope',
            textResult({url: undefined}),
            textResult({url: 42}),
            textResult({name: null, content: 7, publishedAt: {}}),
          ],
        }),
      );
      await expect(search()).resolves.toEqual([
        {title: '', url: 'https://example.com/mars', snippet: ''},
      ]);
    });

    it('returns [] for no results, whether Linkup sends 200 or 400', async () => {
      mockFetch(
        response(200, {results: []}),
        apiError(400, 'SEARCH_QUERY_NO_RESULT'),
      );
      await expect(search()).resolves.toEqual([]);
      await expect(search()).resolves.toEqual([]);
    });

    it.each([
      ['null', null],
      ['no results', {}],
      ['null results', {results: null}],
      ['a sourced answer', {answer: 'x', sources: []}],
      ['HTML', `<html>${UPSTREAM_DETAIL}</html>`],
      ['truncated JSON', '{"results":[{"type":"te'],
      ['an empty body', ''],
    ])('throws a fixed message on a 200 with %s', async (_label, body) => {
      mockFetch(response(200, body));
      expect(await messageOf(search())).toBe('unexpected response');
    });

    it('throws when no key is set without calling fetch', async () => {
      const mock = mockFetch();
      expect(
        await messageOf(
          new LinkupProvider(() => ' ').search('q', {maxResults: 3}),
        ),
      ).toBe('Linkup key not set');
      expect(mock).not.toHaveBeenCalled();
    });

    it.each([
      [400, 'VALIDATION_ERROR'],
      [401, 'UNAUTHORIZED'],
      [402, 'PAYMENT_REQUIRED'],
      [403, 'FORBIDDEN'],
      [500, 'INTERNAL_SERVER_ERROR'],
      [504, 'REQUEST_DEADLINE_EXCEEDED'],
    ])(
      'reports a %i by status only and does not retry it',
      async (status, code) => {
        const mock = mockFetch(apiError(status, code));
        expect(await messageOf(search())).toBe(`request failed (${status})`);
        expect(mock).toHaveBeenCalledTimes(1);
      },
    );

    it.each(MISPLACED_CODES)(
      'goes by the status alone on a %i %s',
      async (status, code) => {
        const mock = mockFetch(apiError(status, code));
        const error = await errorOf(search());

        expect(error.message).toBe(`request failed (${status})`);
        expect(error).toMatchObject({status, code: undefined});
        expect(mock).toHaveBeenCalledTimes(1);
      },
    );

    describe('unexpected failures', () => {
      it.each(LEAKY_FAILURES)(
        'hides %s thrown by the request',
        async (_label, failure) => {
          global.fetch = jest.fn().mockRejectedValue(failure);
          const error = await errorOf(search());

          expect(error.message).toBe('request failed');
          expectNoLeak(error);
        },
      );

      it.each(LEAKY_FAILURES)(
        'hides %s thrown by the body read',
        async (_label, failure) => {
          mockFetch({
            ...response(200, ''),
            text: () => Promise.reject(failure),
          });
          const error = await errorOf(search());

          expect(error.message).toBe('request failed');
          expectNoLeak(error);
        },
      );

      it.each([400, 429, 500])(
        'keeps only the status when a %i body read fails',
        async status => {
          mockFetch({
            ...response(status, '', {'retry-after': '30'}),
            text: () => Promise.reject(new Error(leakyText)),
          });
          const error = await errorOf(search());

          expect(error.message).toBe(`request failed (${status})`);
          expectNoLeak(error);
        },
      );

      it.each([400, 401, 429, 500])(
        'drops an unknown code on a %i',
        async status => {
          mockFetch(apiError(status, `NEW_CODE ${leakyText}`));
          const error = await errorOf(search());

          expect(error.message).toBe(`request failed (${status})`);
          expect(error).toMatchObject({status, code: undefined});
          expectNoLeak(error);
        },
      );
    });

    describe('429', () => {
      beforeEach(() => {
        jest.useFakeTimers();
      });

      it('retries a rate limit once, then returns the hits', async () => {
        const mock = mockFetch(
          apiError(429, 'TOO_MANY_REQUESTS'),
          response(200, {results: [textResult()]}),
        );
        const result = search();
        await jest.advanceTimersByTimeAsync(999);
        expect(mock).toHaveBeenCalledTimes(1);
        await jest.advanceTimersByTimeAsync(1);

        await expect(result).resolves.toHaveLength(1);
        expect(mock).toHaveBeenCalledTimes(2);
      });

      it('reports a repeated rate limit with the fixed message', async () => {
        const mock = mockFetch(
          apiError(429, 'TOO_MANY_REQUESTS'),
          apiError(429, 'TOO_MANY_REQUESTS'),
        );
        const message = messageOf(search());
        await jest.advanceTimersByTimeAsync(5000);

        expect(await message).toBe(LINKUP_RATE_LIMIT_MESSAGE);
        expect(mock).toHaveBeenCalledTimes(2);
      });

      it('does not retry when the server asks for a long wait', async () => {
        const mock = mockFetch(
          apiError(429, 'TOO_MANY_REQUESTS', {'retry-after': '30'}),
        );
        expect(await messageOf(search())).toBe(LINKUP_RATE_LIMIT_MESSAGE);
        expect(mock).toHaveBeenCalledTimes(1);
      });

      it.each([
        ['INSUFFICIENT_FUNDS_CREDITS', LINKUP_NO_CREDIT_MESSAGE],
        ['EXCEED_BUDGET_LIMIT', 'request failed (429)'],
        ['toString', 'request failed (429)'],
      ])('fails at once on %s', async (code, expected) => {
        const mock = mockFetch(apiError(429, code));
        const message = messageOf(search());
        await jest.advanceTimersByTimeAsync(5000);

        expect(await message).toBe(expected);
        expect(mock).toHaveBeenCalledTimes(1);
      });

      it.each([
        ['HTML', `<html>${UPSTREAM_DETAIL}</html>`],
        ['no code', {error: {message: UPSTREAM_DETAIL}}],
        ['null', null],
      ])('treats a body with %s as a plain 429', async (_label, body) => {
        const mock = mockFetch(response(429, body), response(429, body));
        const message = messageOf(search());
        await jest.advanceTimersByTimeAsync(1000);

        expect(await message).toBe('request failed (429)');
        expect(mock).toHaveBeenCalledTimes(2);
      });

      it('sends no retry when stopped during the wait', async () => {
        const mock = mockFetch(
          apiError(429, 'TOO_MANY_REQUESTS'),
          response(200, {results: [textResult()]}),
        );
        const run = new AbortController();
        const message = messageOf(search(run.signal));
        await jest.advanceTimersByTimeAsync(500);
        run.abort();

        expect(await message).toBe('cancelled');
        expect(jest.getTimerCount()).toBe(0);
        await jest.advanceTimersByTimeAsync(5000);
        expect(mock).toHaveBeenCalledTimes(1);
      });
    });

    describe('Stop and timeout', () => {
      it('sends nothing when already stopped', async () => {
        global.fetch = abortableFetch();
        const run = new AbortController();
        run.abort();
        expect(await messageOf(search(run.signal))).toBe('cancelled');
        expect(global.fetch).not.toHaveBeenCalled();
      });

      it.each([
        ['a good body', 200, JSON.stringify({results: [textResult()]})],
        ['a malformed body', 200, '<html>'],
        ['an error body', 400, '{"error":{"code":"SEARCH_QUERY_NO_RESULT"}}'],
      ])(
        'drops %s that finishes arriving after Stop',
        async (_label, status, body) => {
          const run = new AbortController();
          let finishBody!: (text: string) => void;
          const text = jest.fn(
            () =>
              new Promise<string>(resolve => {
                finishBody = resolve;
              }),
          );
          mockFetch({ok: status === 200, status, text} as unknown as Response);

          const message = messageOf(search(run.signal));
          await new Promise(resolve => setImmediate(resolve));
          expect(text).toHaveBeenCalledTimes(1);
          run.abort();
          finishBody(body);

          expect(await message).toBe('cancelled');
        },
      );

      it.each([200, 400, 429])(
        'stops at once when a %i body never arrives',
        async status => {
          global.fetch = stalledBodyFetch(status);
          const run = new AbortController();
          const message = messageOf(search(run.signal));
          await new Promise(resolve => setImmediate(resolve));
          run.abort();

          expect(await message).toBe('cancelled');
          expect(global.fetch).toHaveBeenCalledTimes(1);
        },
      );

      it.each([200, 400, 429])(
        'times out at 12 s when a %i body never arrives',
        async status => {
          jest.useFakeTimers();
          global.fetch = stalledBodyFetch(status);
          const message = messageOf(search());
          await jest.advanceTimersByTimeAsync(12000);
          expect(await message).toBe('timed out');
          await jest.advanceTimersByTimeAsync(5000);
          expect(global.fetch).toHaveBeenCalledTimes(1);
        },
      );

      it('times out at 12 s without a retry', async () => {
        jest.useFakeTimers();
        global.fetch = abortableFetch();
        const message = messageOf(search());
        await jest.advanceTimersByTimeAsync(12000);
        expect(await message).toBe('timed out');
        expect(global.fetch).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe('read', () => {
    const pageUrl = 'https://example.com/a%20b/?q=x%2By&z=1';
    const read = (signal?: AbortSignal) => provider.read(pageUrl, signal);

    it('posts the exact URL and returns the markdown without a title', async () => {
      const mock = mockFetch(
        response(200, {
          markdown: '# Page\n\nBody',
          favicon: 'https://example.com/i.ico',
        }),
      );
      await expect(read()).resolves.toEqual({
        url: pageUrl,
        text: '# Page\n\nBody',
      });

      const [url, init] = mock.mock.calls[0];
      expect(url).toBe('https://api.linkup.so/v1/fetch');
      expect(init?.method).toBe('POST');
      expect(init?.headers).toMatchObject({Authorization: `Bearer ${KEY}`});
      expect(JSON.parse(init?.body as string)).toEqual({
        url: pageUrl,
        mode: 'standard',
        renderJs: false,
      });
    });

    it.each([
      ['blank markdown', {markdown: ' \n '}, 'no readable content'],
      ['no markdown', {favicon: ''}, 'unexpected response'],
      ['non-string markdown', {markdown: ['x']}, 'unexpected response'],
      ['null', null, 'unexpected response'],
      ['HTML', `<html>${UPSTREAM_DETAIL}</html>`, 'unexpected response'],
    ])('throws a fixed message on %s', async (_label, body, expected) => {
      mockFetch(response(200, body));
      expect(await messageOf(read())).toBe(expected);
    });

    it.each([
      [400, 'FETCH_TARGET_NOT_FOUND', 'request failed (400)'],
      [401, 'UNAUTHORIZED', 'request failed (401)'],
      [403, 'FORBIDDEN', 'request failed (403)'],
      [429, 'INSUFFICIENT_FUNDS_CREDITS', LINKUP_NO_CREDIT_MESSAGE],
      [429, 'TOO_MANY_REQUESTS', LINKUP_RATE_LIMIT_MESSAGE],
      [429, 'EXCEED_BUDGET_LIMIT', 'request failed (429)'],
      [500, 'INTERNAL_SERVER_ERROR', 'request failed (500)'],
      [504, 'REQUEST_DEADLINE_EXCEEDED', 'request failed (504)'],
    ])(
      'fails a %i %s once with a fixed message',
      async (status, code, expected) => {
        const mock = mockFetch(apiError(status, code));
        expect(await messageOf(read())).toBe(expected);
        expect(mock).toHaveBeenCalledTimes(1);
      },
    );

    it.each([
      ...MISPLACED_CODES,
      [400, 'SEARCH_QUERY_NO_RESULT'] as [number, string],
    ])('goes by the status alone on a %i %s', async (status, code) => {
      const mock = mockFetch(apiError(status, code));
      expect(await messageOf(read())).toBe(`request failed (${status})`);
      expect(mock).toHaveBeenCalledTimes(1);
    });

    it.each(LEAKY_FAILURES)(
      'hides %s thrown by the request or the body read',
      async (_label, failure) => {
        global.fetch = jest
          .fn()
          .mockRejectedValueOnce(failure)
          .mockResolvedValueOnce({
            ...response(200, ''),
            text: () => Promise.reject(failure),
          });
        for (const error of [await errorOf(read()), await errorOf(read())]) {
          expect(error.message).toBe('request failed');
          expectNoLeak(error);
        }
      },
    );

    it('drops an unknown code', async () => {
      mockFetch(apiError(400, `NEW_CODE ${leakyText}`));
      const error = await errorOf(read());
      expect(error).toMatchObject({status: 400, code: undefined});
      expectNoLeak(error);
    });

    it.each([200, 429])(
      'stops, or times out at 12 s, when a %i body never arrives',
      async status => {
        jest.useFakeTimers();
        global.fetch = stalledBodyFetch(status);
        const run = new AbortController();
        const stopped = messageOf(read(run.signal));
        const timedOut = messageOf(read());
        await jest.advanceTimersByTimeAsync(5000);
        run.abort();
        expect(await stopped).toBe('cancelled');

        await jest.advanceTimersByTimeAsync(7000);
        expect(await timedOut).toBe('timed out');
        expect(global.fetch).toHaveBeenCalledTimes(2);
        expect(jest.getTimerCount()).toBe(0);
      },
    );

    it('throws when no key is set without calling fetch', async () => {
      const mock = mockFetch();
      expect(await messageOf(new LinkupProvider(() => '').read(pageUrl))).toBe(
        'Linkup key not set',
      );
      expect(mock).not.toHaveBeenCalled();
    });

    it('times out at 12 s', async () => {
      jest.useFakeTimers();
      global.fetch = abortableFetch();
      const message = messageOf(read());
      await jest.advanceTimersByTimeAsync(12000);
      expect(await message).toBe('timed out');
    });
  });
});
