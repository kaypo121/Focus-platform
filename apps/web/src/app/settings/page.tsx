'use client';

import { useCallback, useEffect, useState } from 'react';
import type { AccountExportResponse, Device } from '@focusguard/contracts';
import { apiRequest } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useRequireAuth, AuthLoading } from '@/lib/require-auth';

type Privacy = {
  collected: string[];
  neverCollected: string[];
  retention: { activityEventsDays: number; classificationCacheDays: number; backups?: string };
  notes?: string[];
};

export default function SettingsPage() {
  const [accountDeleted, setAccountDeleted] = useState(false);
  const authed = useRequireAuth(accountDeleted ? '/register' : '/login');
  const { user, logout } = useAuth();
  const [devices, setDevices] = useState<Device[]>([]);
  const [privacy, setPrivacy] = useState<Privacy | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [password, setPassword] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const [d, p] = await Promise.all([
        apiRequest<{ devices: Device[] }>('/devices'),
        apiRequest<Privacy>('/account/privacy'),
      ]);
      setDevices(d.devices);
      setPrivacy(p);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    if (authed) void load();
  }, [authed, load]);

  if (!authed) return <AuthLoading />;

  async function exportData() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const data = await apiRequest<AccountExportResponse>('/account/export', { method: 'POST', idempotencyKey: crypto.randomUUID() });
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `focusguard-export-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setNotice('Your data export has been downloaded.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function deleteAccount() {
    setError('');
    setNotice('');
    if (confirmText !== 'DELETE') {
      setError('Type DELETE to confirm.');
      return;
    }
    setBusy(true);
    try {
      await apiRequest('/account', { method: 'DELETE', body: { password, confirmation: 'DELETE' } });
      setAccountDeleted(true);
      await logout();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <div>
        <h1>Settings</h1>
        <p className="muted">Account, devices, privacy and data controls.</p>
      </div>

      {error && <p className="error-text">{error}</p>}
      {notice && <p className="success-text">{notice}</p>}

      <div className="card">
        <h2>Account</h2>
        <p className="muted small">
          {user?.email} {user?.displayName ? `· ${user.displayName}` : ''}
        </p>
        <p className="hint">Member since {user ? new Date(user.createdAt).toLocaleDateString() : '—'}.</p>
      </div>

      <div className="card">
        <h2>Devices</h2>
        {devices.length === 0 ? (
          <div className="empty">No devices registered. Install the FocusGuard extension and sign in.</div>
        ) : (
          <ul className="list">
            {devices.map((d) => (
              <li key={d.id}>
                <div>
                  <strong>{d.name}</strong>
                  <span className="muted small"> · {d.type}</span>
                </div>
                <span className={`pill ${d.enforcementStatus === 'ok' ? 'ok' : d.enforcementStatus === 'unknown' ? '' : 'warn'}`}>
                  {d.enforcementStatus}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="card">
        <h2>Privacy</h2>
        {privacy ? (
          <div className="grid grid-2">
            <div>
              <h3>Collected</h3>
              <ul className="muted small">
                {privacy.collected.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
            <div>
              <h3>Never collected</h3>
              <ul className="muted small">
                {privacy.neverCollected.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          </div>
        ) : (
          <div className="empty"><span className="spinner" aria-label="Loading" /></div>
        )}
        {privacy && (
          <p className="hint">
            Raw activity events are kept {privacy.retention.activityEventsDays} days; classification cache {privacy.retention.classificationCacheDays} days.
            {privacy.retention.backups ? ` Backups: ${privacy.retention.backups}` : ''}
          </p>
        )}
      </div>

      <div className="card">
        <h2>Export your data</h2>
        <p className="muted small">Download a JSON copy of your account, goals, sessions and activity.</p>
        <button className="button primary mt" type="button" onClick={() => void exportData()} disabled={busy}>
          {busy ? 'Preparing…' : 'Export data'}
        </button>
      </div>

      <div className="card">
        <h2>Delete account</h2>
        <p className="muted small">This permanently removes your account and all associated records. This cannot be undone.</p>
        <div className="field mt">
          <label htmlFor="deletePassword">Password</label>
          <input id="deletePassword" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
        </div>
        <div className="field">
          <label htmlFor="deleteConfirm">Type DELETE to confirm</label>
          <input id="deleteConfirm" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} placeholder="DELETE" />
        </div>
        <button className="button danger mt" type="button" onClick={() => void deleteAccount()} disabled={busy}>
          Delete my account
        </button>
      </div>
    </div>
  );
}