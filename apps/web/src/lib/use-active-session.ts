'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { ActiveSessionResponse } from '@focusguard/contracts';
import { apiRequest } from './api';
import { resumeHrefForActiveSession } from './active-session';

/**
 * Redirects setup flows to the existing active session instead of letting the
 * user start a duplicate (or see an empty wizard). The backend decides whether
 * a session is still active and finalizes expired ones first; nothing is
 * cached in browser storage.
 */
export function useActiveSessionRedirect(enabled: boolean): boolean {
  const router = useRouter();
  const [checking, setChecking] = useState(enabled);

  useEffect(() => {
    if (!enabled) {
      setChecking(false);
      return;
    }
    let cancelled = false;
    setChecking(true);
    void (async () => {
      try {
        const active = await apiRequest<ActiveSessionResponse>('/sessions/active');
        const href = resumeHrefForActiveSession(active);
        if (!cancelled && href) {
          router.replace(href);
          return;
        }
      } catch {
        // If the check fails, keep the normal flow. The backend still rejects
        // duplicate prepares and protects every session action.
      }
      if (!cancelled) setChecking(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled, router]);

  return checking;
}
