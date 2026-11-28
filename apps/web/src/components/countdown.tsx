'use client';

import { useEffect, useState } from 'react';

/**
 * Live countdown derived from the committed end time, not a resettable local
 * variable. Reflects the actual scheduled end, so it cannot be gamed by
 * reopening the page.
 */
export function Countdown({ endAt, className = '' }: { endAt: string | null; className?: string }) {
  const [remaining, setRemaining] = useState<number>(() => compute(endAt));

  useEffect(() => {
    setRemaining(compute(endAt));
    if (!endAt) return;
    const id = window.setInterval(() => setRemaining(compute(endAt)), 1000);
    return () => window.clearInterval(id);
  }, [endAt]);

  const text = format(remaining);
  return <div className={`countdown ${remaining <= 60 ? 'ending' : ''} ${className}`.trim()}>{text}</div>;
}

function compute(endAt: string | null): number {
  if (!endAt) return 0;
  return Math.max(0, Math.floor((Date.parse(endAt) - Date.now()) / 1000));
}

function format(total: number): string {
  const s = Math.max(0, total);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}