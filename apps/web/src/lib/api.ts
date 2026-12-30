import type { ApiErrorBody } from '@focusguard/contracts';

// Empty means the API is served from the same origin, which is how the Vercel
// multi-service deployment exposes it through the /api/* rewrite.
export const BACKEND_URL = process.env.NEXT_PUBLIC_BACKEND_URL ?? '';
export const API_PREFIX = '/api/v1';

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

export type Tokens = {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: string;
  refreshTokenExpiresAt: string;
};

const ACCESS_KEY = 'fg.accessToken';
const REFRESH_KEY = 'fg.refreshToken';
const ACCESS_EXP_KEY = 'fg.accessTokenExpiresAt';
const REFRESH_EXP_KEY = 'fg.refreshTokenExpiresAt';

export function storeTokens(tokens: Tokens): void {
  localStorage.setItem(ACCESS_KEY, tokens.accessToken);
  localStorage.setItem(REFRESH_KEY, tokens.refreshToken);
  localStorage.setItem(ACCESS_EXP_KEY, tokens.accessTokenExpiresAt);
  localStorage.setItem(REFRESH_EXP_KEY, tokens.refreshTokenExpiresAt);
}

export function clearTokens(): void {
  localStorage.removeItem(ACCESS_KEY);
  localStorage.removeItem(REFRESH_KEY);
  localStorage.removeItem(ACCESS_EXP_KEY);
  localStorage.removeItem(REFRESH_EXP_KEY);
  localStorage.removeItem('fg.user');
}

export function getAccessToken(): string | null {
  return localStorage.getItem(ACCESS_KEY);
}

export function isTokenExpired(iso: string | null, skewMs = 30_000): boolean {
  if (!iso) return true;
  return Date.parse(iso) - Date.now() <= skewMs;
}

type RequestOptions = {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  anonymous?: boolean;
  idempotencyKey?: string;
  query?: Record<string, string | number | boolean | undefined>;
};

async function buildUrl(path: string, query?: RequestOptions['query']): Promise<string> {
  const base = BACKEND_URL.replace(/\/$/, '');
  if (base) {
    const baseUrl = new URL(base);
    const localHosts = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
    if (baseUrl.protocol !== 'https:' && !localHosts.has(baseUrl.hostname)) {
      throw new Error('The FocusGuard API URL must use HTTPS.');
    }
  }
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const prefixedPath = normalizedPath.startsWith(API_PREFIX) ? normalizedPath : `${API_PREFIX}${normalizedPath}`;
  const search = new URLSearchParams();
  if (query) for (const [k, v] of Object.entries(query)) if (v !== undefined) search.set(k, String(v));
  const queryString = search.toString();
  return `${base}${prefixedPath}${queryString ? `?${queryString}` : ''}`;
}

async function parseError(response: Response): Promise<ApiError> {
  let body: Partial<ApiErrorBody> = {};
  try {
    body = (await response.json()) as Partial<ApiErrorBody>;
  } catch {
    /* non-JSON */
  }
  return new ApiError(body.code ?? 'INTERNAL_ERROR', body.message ?? `Request failed (${response.status})`, response.status, body.requestId, body.details);
}

let refreshPromise: Promise<boolean> | null = null;

export async function refreshTokens(): Promise<boolean> {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    const refreshToken = localStorage.getItem(REFRESH_KEY);
    if (!refreshToken) return false;
    try {
      const response = await fetch(await buildUrl('/auth/refresh'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refreshToken }),
      });
      if (!response.ok) return false;
      // /auth/refresh returns the same envelope as login: { user, tokens }.
      const data = (await response.json()) as { tokens: Tokens };
      if (!data?.tokens?.accessToken) return false;
      storeTokens(data.tokens);
      return true;
    } catch {
      return false;
    } finally {
      refreshPromise = null;
    }
  })();
  return refreshPromise;
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const token = options.anonymous ? null : getAccessToken();
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  if (options.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey;

  let response = await fetch(await buildUrl(path, options.query), {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });

  if (response.status === 401 && !options.anonymous) {
    const refreshed = await refreshTokens();
    if (refreshed) {
      const newToken = getAccessToken();
      const retryHeaders = { ...headers, authorization: `Bearer ${newToken}` };
      response = await fetch(await buildUrl(path, options.query), {
        method: options.method ?? 'GET',
        headers: retryHeaders,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      });
    } else {
      clearTokens();
      throw await parseError(response);
    }
  }

  if (!response.ok) throw await parseError(response);
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  return (text ? JSON.parse(text) : undefined) as T;
}