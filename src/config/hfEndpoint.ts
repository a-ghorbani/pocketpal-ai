import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Runtime-configurable Hugging Face endpoint.
 *
 * Defaults to the official domain. A mirror (e.g. https://hf-mirror.com, or a
 * self-hosted reverse proxy) can be configured from Settings → API settings.
 *
 * This module is deliberately dependency-free (AsyncStorage only) so that
 * `config/urls.ts` and low-level services can read it without importing the
 * MobX stores, which would create a circular import.
 *
 * Security note: the HF access token is still only ever attached to the
 * official `huggingface.co` host (see DownloadManager). The endpoint here only
 * changes where bytes are fetched from.
 */

export const DEFAULT_HF_DOMAIN = 'https://huggingface.co';

const STORAGE_KEY = 'hf_endpoint_v1';

let currentDomain = DEFAULT_HF_DOMAIN;

/**
 * Normalizes user input into an origin without trailing slash.
 * Accepts "hf-mirror.com", "https://hf-mirror.com/", "http://192.168.1.10:8080".
 * Anything unparsable falls back to the official domain.
 */
export const normalizeHfEndpoint = (input?: string | null): string => {
  const raw = (input ?? '').trim();
  if (!raw) {
    return DEFAULT_HF_DOMAIN;
  }

  let value = raw;
  if (!/^https?:\/\//i.test(value)) {
    value = `https://${value}`;
  }
  value = value.replace(/\/+$/, '');

  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return DEFAULT_HF_DOMAIN;
    }
    // Drop any path/query the user may have pasted (e.g. a repo URL).
    return parsed.origin;
  } catch {
    return DEFAULT_HF_DOMAIN;
  }
};

/** The endpoint currently in use (no trailing slash). */
export const getHfDomain = (): string => currentDomain;

/** Host of the endpoint currently in use, for host-gating checks. */
export const getHfHost = (): string => {
  try {
    return new URL(currentDomain).host;
  } catch {
    return 'huggingface.co';
  }
};

/** True when the app is pointed at the official domain. */
export const isDefaultHfEndpoint = (): boolean =>
  currentDomain === DEFAULT_HF_DOMAIN;

/**
 * Updates the in-memory endpoint only. Used at startup while the persisted
 * value is being read, and by the store after a user edit.
 */
export const setHfEndpointRuntime = (input?: string | null): string => {
  currentDomain = normalizeHfEndpoint(input);
  return currentDomain;
};

/** Restores the persisted endpoint (call once during app init). */
export const loadHfEndpoint = async (): Promise<string> => {
  try {
    const stored = await AsyncStorage.getItem(STORAGE_KEY);
    currentDomain = normalizeHfEndpoint(stored);
  } catch {
    currentDomain = DEFAULT_HF_DOMAIN;
  }
  return currentDomain;
};

/** Persists (or clears, when empty) a user-provided endpoint. */
export const persistHfEndpoint = async (
  input?: string | null,
): Promise<string> => {
  const normalized = setHfEndpointRuntime(input);
  try {
    if (normalized === DEFAULT_HF_DOMAIN) {
      await AsyncStorage.removeItem(STORAGE_KEY);
    } else {
      await AsyncStorage.setItem(STORAGE_KEY, normalized);
    }
  } catch {
    // Non-fatal: the in-memory value still applies for this session.
  }
  return normalized;
};
