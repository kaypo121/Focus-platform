'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import type { SessionHistoryResponse } from '@focusguard/contracts';
import { sessionPath } from '@/lib/active-session';
import { apiRequest } from '@/lib/api';
import { statusLabel, statusTone, strictnessLabel } from '@/lib/labels';
import { useRequireAuth, AuthLoading } from '@/lib/require-auth';

export default function HistoryPage() {
  const authed = useRequireAuth();
  const [data, setData] = useState<SessionHistoryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setData(await apiRequest<SessionHistoryResponse>('/sessions/history', { query: { limit: 20 } }));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authed) void load();
  }, [authed, load]);

  if (!authed) return <AuthLoading />;

  return (
    <div className="stack">
      <div className="row between">
        <div>
          <h1>History</h1>
          <p className="muted">Your previous focus sessions and weekly totals.</p>
        </div>
        <button className="button sm" type="button" onClick={() => void load()}>
          Refresh
        </button>
      </div>

      {error && <p className="error-text">{error}</p>}

      {data && data.weeklyTotals.length > 0 && (
        <div className="grid grid-3">
          {data.weeklyTotals.slice(0, 3).map((week) => (
            <div className="card stat" key={week.weekStart}>
              <span className="label">Week of {new Date(week.weekStart).toLocaleDateString()}</span>
              <span className="value">{formatDuration(week.focusedSeconds)}</span>
              <span className="hint">{week.sessions} sessions</span>
            </div>
          ))}
        </div>
      )}

      <div className="card">
        {loading ? (
          <div className="empty"><span className="spinner" aria-label="Loading" /></div>
        ) : !data || data.items.length === 0 ? (
          <div className="empty">No sessions yet. Start one from the dashboard or the extension, and it will show up here.</div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th style={{ textAlign: 'left' }}>Goal</th>
                <th>Date</th>
                <th>Duration</th>
                <th>Mode</th>
                <th>Set aside</th>
                <th>Overrides</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((item) => (
                <tr key={item.id}>
                  <td style={{ textAlign: 'left' }}>
                    <Link href={sessionPath(item.id)}>{item.goalTitle}</Link>
                  </td>
                  <td>{item.startedAt ? new Date(item.startedAt).toLocaleDateString() : '—'}</td>
                  <td>{item.durationMinutes}m</td>
                  <td>{strictnessLabel(item.strictness)}</td>
                  <td className="mono">{item.blocks}</td>
                  <td className="mono">{item.overrides}</td>
                  <td>
                    <span className={`pill ${statusTone(item.completionStatus)}`}>{statusLabel(item.completionStatus)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}