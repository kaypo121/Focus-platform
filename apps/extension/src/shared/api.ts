import type { ApiErrorBody } from '@focusguard/contracts';
import { CONFIG } from './config';

const API_PREFIX = '/api/v1';
import { getItem, setItem } from './storage';
import { STORAGE_KEYS } from './storage-keys';
import type { AuthState } from './types';

export class ApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
    public readonly requestId?: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

type RequestOptions = {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** Skip the Authorization header (register/login/refresh). */
  anonymous?: boolean;
  /** Skip automatic refresh + retry on 401. */
  noAuthRetry?: boolean;
  idempotencyKey?: string;
  query?: Record<string, string | number | boolean | undefined>;
};

let refreshPromise: Promise<boolean> | null = null;

export function isAuthenticated(): Promise<AuthState | null> {
  return getItem<AuthState | null>(STORAGE_KEYS.auth, null as unknown as AuthState);
}

export async function setAuth(auth: AuthState): Promise<void> {
  await setItem(STORAGE_KEYS.auth, auth);
}

export async function clearAuth(): Promise<void> {
  await chrome.storage.local.remove(STORAGE_KEYS.auth);
}

function buildUrl(path: string, query?: RequestOptions['query']): string {
  const base = CONFIG.apiBaseUrl.replace(/\/$/, '');
  const baseUrl = new URL(base);
  const localHosts = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
  if (baseUrl.protocol !== 'https:' && !localHosts.has(baseUrl.hostname)) {
    throw new Error('The FocusGuard API base URL must use HTTPS.');
  }
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const prefixedPath = normalizedPath.startsWith(API_PREFIX) ? normalizedPath : `${API_PREFIX}${normalizedPath}`;
  const url = new URL(`${base}${prefixedPath}`);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}

async function parseError(response: Response): Promise<ApiError> {
  let body: Partial<ApiErrorBody> = {};
  try {
    body = (await response.json()) as Partial<ApiErrorBody>;
  } catch {
    // non-JSON error body
  }
  return new ApiError(
    body.code ?? 'INTERNAL_ERROR',
    body.message ?? `Request failed with status ${response.status}`,
    response.status,
    body.requestId,
    body.details,
  );
}

async function rawRequest(path: string, options: RequestOptions, auth: AuthState | null): Promise<Response> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (!options.anonymous && auth?.accessToken) {
    headers.authorization = `Bearer ${auth.accessToken}`;
  }
  if (options.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30_000);
  try {
    return await fetch(buildUrl(path, options.query), {
      method: options.method ?? 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Core request helper. On a 401 it attempts a single refresh + retry using the
 * stored refresh token, then clears auth if refresh fails.
 */
export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  let auth = options.anonymous ? null : await isAuthenticated();
  let response = await rawRequest(path, options, auth);

  if (response.status === 401 && !options.anonymous && !options.noAuthRetry && auth) {
    const refreshed = await refreshAccessToken(auth);
    if (refreshed) {
      auth = await isAuthenticated();
      response = await rawRequest(path, options, auth);
    } else {
      await clearAuth();
      throw await parseError(response);
    }
  }

  if (!response.ok) throw await parseError(response);
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

/** Single-flight token refresh to avoid stampeding the refresh endpoint. */
async function refreshAccessToken(auth: AuthState): Promise<boolean> {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    try {
      const response = await rawRequest(
        '/auth/refresh',
        { method: 'POST', anonymous: true, noAuthRetry: true, body: { refreshToken: auth.refreshToken } },
        null,
      );
      if (!response.ok) return false;
      // /auth/refresh returns the same envelope as login: { user, tokens }.
      const data = (await response.json()) as {
        tokens?: {
          accessToken: string;
          refreshToken: string;
          accessTokenExpiresAt: string;
          refreshTokenExpiresAt: string;
        };
      };
      const tokens = data?.tokens;
      if (!tokens?.accessToken) return false;
      const current = await isAuthenticated();
      if (!current) return false;
      await setAuth({
        ...current,
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        accessTokenExpiresAt: tokens.accessTokenExpiresAt,
        refreshTokenExpiresAt: tokens.refreshTokenExpiresAt,
      });
      return true;
    } catch {
      return false;
    } finally {
      refreshPromise = null;
    }
  })();
  return refreshPromise;
}

/** True when the stored access token is expired or about to expire. */
export async function isAccessTokenExpired(skewMs = 30_000): Promise<boolean> {
  const auth = await isAuthenticated();
  if (!auth) return true;
  return Date.parse(auth.accessTokenExpiresAt) - Date.now() <= skewMs;
}