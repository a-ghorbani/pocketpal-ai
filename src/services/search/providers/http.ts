/**
 * Body-size cap stops a hostile/oversized response from buffering into JS memory
 * and OOMing a device holding a multi-GB model. Calls throw — never silent-empty.
 */

const DEFAULT_TIMEOUT_MS = 12000;

const MAX_BODY_BYTES = 2 * 1024 * 1024;

/** A non-ok response. `code` is the provider's own error code; the body is never kept. */
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code?: string,
  ) {
    super(`request failed (${status})`);
    this.name = 'HttpError';
  }
}

export const requireKey = (key: string, providerLabel: string): string => {
  if (!key || key.trim().length === 0) {
    throw new Error(`${providerLabel} key not set`);
  }
  return key.trim();
};

/** The timeout and the caller's signal cover the request and all of `consume`. */
const withTimeout = async <T>(
  input: string,
  init: RequestInit,
  timeoutMs: number,
  consume: (res: Response) => Promise<T>,
): Promise<T> => {
  const callerSignal = init.signal;
  if (callerSignal?.aborted) {
    throw new Error('cancelled');
  }
  const controller = new AbortController();
  let firedBy: 'caller' | 'timer' | undefined;
  const fire = (source: 'caller' | 'timer') => {
    firedBy ??= source;
    controller.abort();
  };
  // A body read may ignore the fetch signal, so the abort has to reject by itself.
  const aborted = new Promise<never>((_resolve, reject) => {
    controller.signal.addEventListener('abort', () =>
      reject(new Error('aborted')),
    );
  });
  const request = async () =>
    consume(
      await fetch(input, {
        ...init,
        credentials: 'omit',
        signal: controller.signal,
      }),
    );
  const onCallerAbort = () => fire('caller');
  const timer = setTimeout(() => fire('timer'), timeoutMs);
  callerSignal?.addEventListener('abort', onCallerAbort);
  try {
    return await Promise.race([request(), aborted]);
  } catch (e) {
    if (firedBy === 'caller') {
      throw new Error('cancelled');
    }
    if (firedBy === 'timer') {
      throw new Error('timed out');
    }
    throw e;
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
  }
};

const assertWithinDeclaredSize = (res: Response): void => {
  const declared = res.headers?.get?.('content-length');
  if (declared) {
    const bytes = Number(declared);
    if (Number.isFinite(bytes) && bytes > MAX_BODY_BYTES) {
      throw new Error('response too large');
    }
  }
};

const DEFAULT_RETRY_WAIT_MS = 1000;

const MAX_RETRY_WAIT_MS = 2000;

const parseSecondsMs = (value: string): number | null =>
  /^\d+(\.\d+)?$/.test(value.trim()) ? Number(value) * 1000 : null;

const retryAfterMs = (value: string): number | null => {
  const seconds = parseSecondsMs(value);
  if (seconds !== null) {
    return seconds;
  }
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : date - Date.now();
};

const rateLimitResetMs = (value: string): number | null => {
  const waits = value
    .split(',')
    .map(parseSecondsMs)
    .filter((ms): ms is number => ms !== null);
  return waits.length > 0 ? Math.min(...waits) : null;
};

/** The wait before retrying a 429, or null when the server asks for longer. */
const rateLimitRetryWaitMs = (res: Response): number | null => {
  const retryAfter = res.headers?.get?.('retry-after');
  const reset =
    res.headers?.get?.('x-ratelimit-reset') ??
    res.headers?.get?.('ratelimit-reset');
  const hint =
    retryAfter != null
      ? retryAfterMs(retryAfter)
      : reset != null
        ? rateLimitResetMs(reset)
        : null;
  if (hint === null || hint < 0) {
    return DEFAULT_RETRY_WAIT_MS;
  }
  return hint <= MAX_RETRY_WAIT_MS ? hint : null;
};

const waitOrCancel = (ms: number, signal?: AbortSignal | null) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('cancelled'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(new Error('cancelled'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort);
  });

const readJson = async (res: Response): Promise<unknown> => {
  assertWithinDeclaredSize(res);
  // RN fetch can't stream-cap; bound the text before JSON.parse so an unsized
  // over-cap body isn't parsed into an even larger object.
  const text = await res.text();
  if (text.length > MAX_BODY_BYTES) {
    throw new Error('response too large');
  }
  return JSON.parse(text);
};

type ReadErrorCode = (body: any) => unknown;

const toHttpError = async (
  res: Response,
  readErrorCode?: ReadErrorCode,
): Promise<HttpError> => {
  let code: unknown;
  try {
    code = readErrorCode?.(await readJson(res));
  } catch {
    // No readable code; the status alone describes the failure.
  }
  return new HttpError(res.status, typeof code === 'string' ? code : undefined);
};

interface FetchJsonOptions {
  timeoutMs?: number;
  /** Retry a 429 once. A function decides from the code `readErrorCode` found. */
  retryOn429?: boolean | ((code?: string) => boolean);
  /** Picks the error code out of a parsed error body. */
  readErrorCode?: ReadErrorCode;
}

type FetchJsonResult<T> =
  | {ok: true; data: T}
  | {ok: false; res: Response; error: HttpError};

export const fetchJson = async <T>(
  input: string,
  init: RequestInit,
  {
    timeoutMs = DEFAULT_TIMEOUT_MS,
    retryOn429 = false,
    readErrorCode,
  }: FetchJsonOptions = {},
): Promise<T> => {
  const attempt = () =>
    withTimeout(
      input,
      init,
      timeoutMs,
      async (res): Promise<FetchJsonResult<T>> =>
        res.ok
          ? {ok: true, data: (await readJson(res)) as T}
          : {ok: false, res, error: await toHttpError(res, readErrorCode)},
    );

  let result = await attempt();
  if (!result.ok) {
    const {res, error} = result;
    const retry =
      res.status === 429 &&
      (typeof retryOn429 === 'function' ? retryOn429(error.code) : retryOn429);
    const retryWaitMs = retry ? rateLimitRetryWaitMs(res) : null;
    if (retryWaitMs === null) {
      throw error;
    }
    await waitOrCancel(retryWaitMs, init.signal);
    result = await attempt();
    if (!result.ok) {
      throw result.error;
    }
  }
  return result.data;
};

export const fetchText = async (
  input: string,
  init: RequestInit,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<string> => {
  // Covers the request only; the body read below is not timed.
  const res = await withTimeout(input, init, timeoutMs, async r => r);
  if (!res.ok) {
    throw new Error(`request failed (${res.status})`);
  }
  assertWithinDeclaredSize(res);
  // RN fetch is XHR-backed (no streaming reader), so the full body is
  // materialized here before this slice — the clamp caps output, not peak memory.
  const text = await res.text();
  return text.length > MAX_BODY_BYTES ? text.slice(0, MAX_BODY_BYTES) : text;
};
