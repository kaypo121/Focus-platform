'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth';

/**
 * Redirects to `redirectTo` (default /login) when unauthenticated; renders a
 * spinner while loading. A page may pass a different destination when a
 * deliberate sign-out path, such as account deletion, should land elsewhere.
 */
export function useRequireAuth(redirectTo = '/login'): boolean {
  const { user, loading } = useAuth();
  const router = useRouter();
  useEffect(() => {
    if (!loading && !user) router.replace(redirectTo);
  }, [loading, user, router, redirectTo]);
  return !loading && Boolean(user);
}

export function AuthLoading() {
  return (
    <div className="empty">
      <span className="spinner" aria-label="Loading" />
    </div>
  );
}