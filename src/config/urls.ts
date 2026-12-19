import {FIREBASE_FUNCTIONS_URL} from '@env';

import {DEFAULT_HF_DOMAIN, getHfDomain} from './hfEndpoint';

/**
 * Kept for backward compatibility (default official domain). Prefer
 * `getHfDomain()` — it reflects the endpoint the user configured in Settings
 * (official domain or a mirror such as https://hf-mirror.com).
 */
export const HF_DOMAIN = DEFAULT_HF_DOMAIN;
export const HF_API_BASE = `${DEFAULT_HF_DOMAIN}/api/models`;

export const REPO_URL = 'https://github.com/a-ghorbani/pocketpal-ai';
export const APPLE_EULA_URL =
  'https://www.apple.com/legal/internet-services/itunes/dev/stdeula/';
export const APPLE_MEDIA_TERMS_URL =
  'https://www.apple.com/legal/internet-services/itunes/us/terms.html';

// Fallback for Firebase Functions URL if not configured
const FIREBASE_BASE =
  FIREBASE_FUNCTIONS_URL || 'https://placeholder-firebase-functions.com';

export const urls = {
  // API URLs — resolved at call time so a mirror chosen in Settings applies
  // immediately, without restarting the app.
  modelsList: () => `${getHfDomain()}/api/models`,
  modelTree: (modelId: string) =>
    `${getHfDomain()}/api/models/${modelId}/tree/main`,
  modelSpecs: (modelId: string) => `${getHfDomain()}/api/models/${modelId}`,

  // Web URLs
  modelDownloadFile: (modelId: string, filename: string) =>
    `${getHfDomain()}/${modelId}/resolve/main/${filename}`,
  modelWebPage: (modelId: string) => `${getHfDomain()}/${modelId}`,

  // Benchmark Endpoint
  benchmarkSubmit: () => `${FIREBASE_BASE}/api/v1/submit`,

  // Feedback Endpoint
  feedbackSubmit: () => `${FIREBASE_BASE}/feedback`,
};
