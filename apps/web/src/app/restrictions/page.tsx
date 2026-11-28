'use client';

import { useCallback, useEffect, useState } from 'react';
import type { Restriction } from '@focusguard/contracts';
import { CATEGORY_DESCRIPTIONS, CATEGORY_LABELS, RESTRICTION_CATEGORIES } from '@focusguard/contracts';
import { apiRequest } from '@/lib/api';
import { useRequireAuth, AuthLoading } from '@/lib/require-auth';

export default function RestrictionsPage() {
  const authed = useRequireAuth();
  const [restrictions, setRestrictions] = useState<Restriction[]>([]);
  const [domain, setDomain] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiRequest<{ restrictions: Restriction[] }>('/restrictions');
      setRestrictions(data.restrictions);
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

  async function addDomain(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setNotice('');
    try {
      await apiRequest('/restrictions', { method: 'POST', body: { kind: 'domain', value: domain } });
      setDomain('');
      setNotice('Website added.');
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function addCategory(category: string) {
    setError('');
    setNotice('');
    try {
      await apiRequest('/restrictions', { method: 'POST', body: { kind: 'category', value: category } });
      setNotice(`${CATEGORY_LABELS[category as keyof typeof CATEGORY_LABELS]} category added.`);
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function remove(id: string) {
    try {
      await apiRequest(`/restrictions/${id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const activeCategories = new Set(restrictions.filter((r) => r.kind === 'category').map((r) => r.value));
  const domainRestrictions = restrictions.filter((r) => r.kind === 'domain');

  return (
    <div className="stack">
      <div>
        <h1>Restrictions</h1>
        <p className="muted">These are always blocked during a session. Manual restrictions take priority over AI decisions.</p>
      </div>

      {error && <p className="error-text">{error}</p>}
      {notice && <p className="success-text">{notice}</p>}

      <div className="grid grid-2">
        <div className="card">
          <h2>Block a website</h2>
          <form onSubmit={addDomain} className="row" style={{ alignItems: 'flex-end' }}>
            <div className="field" style={{ flex: 1 }}>
              <label htmlFor="domain">Domain</label>
              <input id="domain" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="instagram.com" required />
            </div>
            <button className="button primary" type="submit">
              Add
            </button>
          </form>
          <p className="hint">Subdomains are included. Lookalike domains (e.g. notinstagram.com) are not matched.</p>
        </div>

        <div className="card">
          <h2>Block a category</h2>
          <div className="chips">
            {RESTRICTION_CATEGORIES.map((category) => {
              const active = activeCategories.has(category);
              return (
                <button
                  key={category}
                  type="button"
                  className={`chip ${active ? 'selected' : ''}`}
                  onClick={() => (active ? undefined : void addCategory(category))}
                  title={CATEGORY_DESCRIPTIONS[category]}
                  disabled={active}
                >
                  {CATEGORY_LABELS[category]}
                  {active ? ' ✓' : ''}
                </button>
              );
            })}
          </div>
          <p className="hint">Category lists are curated and expanded to domains inside your signed session policy.</p>
        </div>
      </div>

      <div className="card">
        <h2>Saved restrictions</h2>
        {loading ? (
          <div className="empty"><span className="spinner" aria-label="Loading" /></div>
        ) : restrictions.length === 0 ? (
          <div className="empty">No restrictions saved yet.</div>
        ) : (
          <ul className="list">
            {restrictions.map((r) => (
              <li key={r.id}>
                <div>
                  <strong>{r.label}</strong>
                  <span className="pill" style={{ marginLeft: 8 }}>{r.kind}</span>
                </div>
                <button className="button ghost sm" type="button" onClick={() => void remove(r.id)}>
                  Remove
                </button>
              </li>
            ))}
            {domainRestrictions.length === 0 && <li className="muted small">No individual websites saved.</li>}
          </ul>
        )}
      </div>
    </div>
  );
}