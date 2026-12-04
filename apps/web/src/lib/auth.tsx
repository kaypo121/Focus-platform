'use client';

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { AuthResponse, AuthUser } from '@focusguard/contracts';
import { apiRequest, clearTokens, getAccessToken, isTokenExpired, refreshTokens, storeTokens } from './api';

type AuthContextValue = {
  user: AuthUser | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string, displayName?: string) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

const USER_KEY = 'fg.user';

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;

    const bootstrap = async (): Promise<void> => {
      const token = getAccessToken();
      const stored = localStorage.getItem(USER_KEY);

      if (token && stored && !isTokenExpired(localStorage.getItem('fg.accessTokenExpiresAt'))) {
        try {
          if (!cancelled) setUser(JSON.parse(stored) as AuthUser);
        } catch {
          localStorage.removeItem(USER_KEY);
        }
        if (!cancelled) setLoading(false);
        return;
      }

      // The access token is missing or expired. A stored refresh token may still
      // be valid, so rotate it instead of forcing the user to sign in again.
      const refreshToken = localStorage.getItem('fg.refreshToken');
      if (refreshToken) {
        const refreshed = await refreshTokens();
        if (refreshed) {
          try {
            const me = await apiRequest<AuthUser>('/auth/me');
            localStorage.setItem(USER_KEY, JSON.stringify(me));
            if (!cancelled) setUser(me);
          } catch {
            clearTokens();
            localStorage.removeItem(USER_KEY);
            if (!cancelled) setUser(null);
          }
        } else {
          clearTokens();
          localStorage.removeItem(USER_KEY);
          if (!cancelled) setUser(null);
        }
      } else if (!cancelled) {
        setUser(null);
      }

      if (!cancelled) setLoading(false);
    };

    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, []);

  const applyAuth = useCallback((data: AuthResponse) => {
    storeTokens(data.tokens);
    localStorage.setItem(USER_KEY, JSON.stringify(data.user));
    setUser(data.user);
  }, []);

  const login = useCallback(
    async (email: string, password: string) => {
      const data = await apiRequest<AuthResponse>('/auth/login', { method: 'POST', anonymous: true, body: { email, password } });
      applyAuth(data);
    },
    [applyAuth],
  );

  const register = useCallback(
    async (email: string, password: string, displayName?: string) => {
      const data = await apiRequest<AuthResponse>('/auth/register', {
        method: 'POST',
        anonymous: true,
        body: { email, password, ...(displayName ? { displayName } : {}) },
      });
      applyAuth(data);
    },
    [applyAuth],
  );

  const logout = useCallback(async () => {
    const refreshToken = localStorage.getItem('fg.refreshToken');
    try {
      // Logout is an authenticated route: send the bearer token so the server
      // can revoke this refresh token instead of leaving it valid.
      await apiRequest('/auth/logout', {
        method: 'POST',
        body: refreshToken ? { refreshToken } : {},
      });
    } catch {
      /* best effort */
    }
    clearTokens();
    localStorage.removeItem(USER_KEY);
    setUser(null);
  }, []);

  const refresh = useCallback(async () => {
    const data = await apiRequest<AuthUser>('/auth/me');
    localStorage.setItem(USER_KEY, JSON.stringify(data));
    setUser(data);
  }, []);

  return <AuthContext.Provider value={{ user, loading, login, register, logout, refresh }}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}