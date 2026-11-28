'use client';

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { AuthResponse, AuthUser } from '@focusguard/contracts';
import { apiRequest, clearTokens, getAccessToken, isTokenExpired, storeTokens } from './api';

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
    const token = getAccessToken();
    const stored = localStorage.getItem(USER_KEY);
    if (token && stored && !isTokenExpired(localStorage.getItem('fg.accessTokenExpiresAt'))) {
      try {
        setUser(JSON.parse(stored) as AuthUser);
      } catch {
        localStorage.removeItem(USER_KEY);
      }
    } else if (!token) {
      setUser(null);
    }
    setLoading(false);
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
      await apiRequest('/auth/logout', { method: 'POST', anonymous: true, body: { refreshToken } });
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