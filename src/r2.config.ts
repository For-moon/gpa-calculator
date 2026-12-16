export type R2Config = {
  workerUrl: string;
  syncToken: string;
};

const PLACEHOLDER_URL_FRAGMENTS = ['your-worker', 'example.com'];
const PLACEHOLDER_TOKEN_FRAGMENT = 'YOUR_SECRET_SYNC_TOKEN';

/**
 * Normalizes a Cloudflare Worker base URL: trims whitespace, validates http/https,
 * and strips trailing slashes. Returns '' if invalid.
 */
export function normalizeWorkerUrl(url: string): string {
  if (typeof url !== 'string') {
    return '';
  }

  const trimmed = url.trim();
  if (!trimmed) {
    return '';
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    if (!parsed.hostname) {
      return '';
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return '';
  }
}

/**
 * Returns true only when workerUrl is a valid non-placeholder HTTP(S) URL
 * and syncToken is non-empty and not the default placeholder.
 */
export function isR2Configured(config: R2Config): boolean {
  const normalizedUrl = normalizeWorkerUrl(config.workerUrl);
  if (!normalizedUrl) {
    return false;
  }

  const lowerUrl = normalizedUrl.toLowerCase();
  if (
    config.workerUrl.includes('YOUR-WORKER') ||
    PLACEHOLDER_URL_FRAGMENTS.some((fragment) => lowerUrl.includes(fragment))
  ) {
    return false;
  }

  const token = typeof config.syncToken === 'string' ? config.syncToken.trim() : '';
  if (!token || token.includes(PLACEHOLDER_TOKEN_FRAGMENT)) {
    return false;
  }

  return true;
}

export const R2_CONFIG: R2Config = {
  workerUrl: (import.meta.env.VITE_R2_WORKER_URL || 'https://YOUR-WORKER.workers.dev').trim(),
  syncToken: (import.meta.env.VITE_R2_SYNC_TOKEN || 'YOUR_SECRET_SYNC_TOKEN').trim(),
};
