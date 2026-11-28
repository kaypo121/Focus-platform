'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import type { ActiveSessionResponse, AnalyticsSummaryResponse, Device, SessionHistoryResponse } from '@focusguard/contracts';
import { apiRequest } from '@/lib/api';
import { useRequireAuth, AuthLoading } from '@/lib/require-auth';
import { Countdown } from '@/components/countdown';

export default function DashboardPage() {
  const authed = useRequireAuth();
  const [active, setActive] = useState<ActiveSessionResponse | null>(null);
  const [devices, setDevices] = useState<Device[]>([]);
  const [summary, setSummary] = useState<AnalyticsSummaryResponse | null>(null);
  const [history, setHistory] = useState<SessionHistoryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [a, d, s, h] = await Promise.all([
        apiRequest<ActiveSessionResponse>('/sessions/active'),
        apiRequest<{ devices: Device[] }>('/devices'),
        apiRequest<AnalyticsSummaryResponse>('/analytics/summary'),
        apiRequest<SessionHistoryResponse>('/sessions/history', { query: { limit: 5 } }),
      ]);
      setActive(a);
      setDevices(d.devices);
      setSummary(s);
      setHistory(h);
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

  const session = active?.session ?? null;
  const extension = devices.find((d) => d.type === 'chrome_extension' || d.type === 'edge_extension');
  const current = summary?.current;

  return (
    <div className="stack">
      <div className="row between">
        <div>
          <h1>Dashboard</h1>
          <p className="muted">Your focus at a glance.</p>
        </div>
        <button className="button sm" type="button" onClick={() => void load()}>
          Refresh
        </button>
      </div>

      {error && <p className="error-text">{error}</p>}

      {/* Active session */}
      <div className="card">
        {session ? (
          <div className="grid grid-2">
            <div>
              <p className="label faint small">Current goal</p>
              <h2>{session.goalTitle}</h2>
              <div className="row" style={{ gap: 8 }}>
                <span className={`pill ${session.strictness === 'strict' ? 'strict' : ''}`}>{session.strictness}</span>
                <span className="pill ok">{session.status}</span>
              </div>
            </div>
            <div>
              <p className="label faint small">Remaining</p>
              <Countdown endAt={session.scheduledEndAt} />
              <p className="hint">Ends {session.scheduledEndAt ? new Date(session.scheduledEndAt).toLocaleTimeString() : '—'}</p>
            </div>
          </div>
        ) : (
          <div className="empty">
            <p>No active focus session.</p>
            <p className="hint">Define a goal, commit to a duration, and let the extension protect your focus.</p>
            <Link href="/sessions/new" className="button primary sm mt">
              Start a session
            </Link>
          </div>
        )}
      </div>

      {/* Protection + quick stats */}
      <div className="grid grid-3">
        <div className="card stat">
          <span className="label">Protection</span>
          <span className="value">
            <span className={`pill ${extension?.enforcementStatus === 'ok' ? 'ok' : extension ? 'warn' : 'danger'}`}>
              {extension?.enforcementStatus ?? 'no device'}
            </span>
          </span>
          <span className="hint">{extension ? `Last seen ${extension.lastSeenAt ? new Date(extension.lastSeenAt).toLocaleString() : 'never'}` : 'Install the extension to enable protection.'}</span>
        </div>
        <div className="card stat">
          <span className="label">Focused this week</span>
          <span className="value">{formatDuration(current?.focusedSeconds ?? 0)}</span>
          <span className="hint">Behavioural indicator</span>
        </div>
        <div className="card stat">
          <span className="label">Sessions completed</span>
          <span className="value">{current?.sessionsCompleted ?? 0}</span>
          <span className="hint">{summary?.activeDays ?? 0} active days</span>
        </div>
      </div>

      {/* Recent sessions */}
      <div className="card">
        <div className="row between mb">
          <h2 className="mb">Recent sessions</h2>
          <Link href="/history" className="button ghost sm">
            View all
          </Link>
        </div>
        {history && history.items.length > 0 ? (
          <ul className="list">
            {history.items.map((item) => (
              <li key={item.id}>
                <div>
                  <strong>{item.goalTitle}</strong>
                  <span className="muted small"> · {item.durationMinutes} min · {item.strictness}</span>
                </div>
                <span className={`pill ${item.completionStatus === 'completed' ? 'ok' : item.completionStatus === 'unlocked' ? 'warn' : ''}`}>
                  {item.completionStatus}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <div className="empty">No sessions yet.</div>
        )}
      </div>

      {/* Classifier quality */}
      {summary && (
        <div className="card">
          <h2>Classifier quality</h2>
          <div className="grid grid-3">
            <div className="stat">
              <span className="label">Uncertain rate</span>
              <span className="value">{pct(summary.classifier.uncertainRate)}</span>
            </div>
            <div className="stat">
              <span className="label">Override rate</span>
              <span className="value">{pct(summary.classifier.overrideRate)}</span>
            </div>
            <div className="stat">
              <span className="label">Avg latency</span>
              <span className="value">{Math.round(summary.classifier.avgLatencyMs)} ms</span>
            </div>
          </div>
          <p className="hint">These are operational metrics, not a productivity score.</p>
        </div>
      )}

      {loading && (
        <div className="empty">
          <span className="spinner" aria-label="Loading" />
        </div>
      )}
    </div>
  );
}

function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function pct(value: number): string {
  return `${Math.round(value * 100)}%`;
}