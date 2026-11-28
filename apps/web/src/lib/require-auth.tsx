'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth';

/** Redirects to /login when unauthenticated; renders a spinner while loading. */
export function useRequireAuth(): boolean {
  const { user, loading } = useAuth();
  const router = useRouter();
  useEffect(() => {
    if (!loading && !user) router.replace('/login');
  }, [loading, user, router]);
  return !loading && Boolean(user);
}

export function AuthLoading() {
  return (
    <div className="empty">
      <span className="spinner" aria-label="Loading" />
    </div>
  );
}