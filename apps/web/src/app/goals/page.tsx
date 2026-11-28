'use client';

import { useCallback, useEffect, useState } from 'react';
import type { Goal } from '@focusguard/contracts';
import { apiRequest, ApiError } from '@/lib/api';
import { useRequireAuth, AuthLoading } from '@/lib/require-auth';

export default function GoalsPage() {
  const authed = useRequireAuth();
  const [goals, setGoals] = useState<Goal[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<Goal | 'new' | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiRequest<{ goals: Goal[] }>('/goals');
      setGoals(data.goals);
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

  async function remove(id: string) {
    if (!confirm('Delete this goal? Sessions keep their goal title.')) return;
    try {
      await apiRequest(`/goals/${id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="stack">
      <div className="row between">
        <div>
          <h1>Goals</h1>
          <p className="muted">What do you want to accomplish? FocusGuard classifies pages against your active goal.</p>
        </div>
        <button className="button primary" type="button" onClick={() => setEditing('new')}>
          New goal
        </button>
      </div>

      {error && <p className="error-text">{error}</p>}

      {loading ? (
        <div className="empty"><span className="spinner" aria-label="Loading" /></div>
      ) : goals.length === 0 ? (
        <div className="card empty">
          <p>No goals yet.</p>
          <p className="hint">Create a goal such as “Learn Python and build an inventory app”.</p>
        </div>
      ) : (
        <div className="grid grid-2">
          {goals.map((goal) => (
            <div className="card" key={goal.id}>
              <div className="row between">
                <h3 className="mb">{goal.title}</h3>
                <div className="row" style={{ gap: 8 }}>
                  <button className="button ghost sm" type="button" onClick={() => setEditing(goal)}>
                    Edit
                  </button>
                  <button className="button ghost sm" type="button" onClick={() => void remove(goal.id)}>
                    Delete
                  </button>
                </div>
              </div>
              <p className="muted small">{goal.description}</p>
            </div>
          ))}
        </div>
      )}

      {editing && (
        <GoalEditor
          goal={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await load();
          }}
        />
      )}
    </div>
  );
}

function GoalEditor({ goal, onClose, onSaved }: { goal: Goal | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const [title, setTitle] = useState(goal?.title ?? '');
  const [description, setDescription] = useState(goal?.description ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      if (goal) {
        await apiRequest(`/goals/${goal.id}`, { method: 'PATCH', body: { title, description } });
      } else {
        await apiRequest('/goals', { method: 'POST', body: { title, description } });
      }
      await onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save goal.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card" role="dialog" aria-modal="true" aria-label={goal ? 'Edit goal' : 'New goal'}>
      <h2>{goal ? 'Edit goal' : 'New goal'}</h2>
      <form onSubmit={save} className="stack">
        <div className="field">
          <label htmlFor="goalTitle">Title</label>
          <input id="goalTitle" value={title} onChange={(e) => setTitle(e.target.value)} minLength={3} maxLength={120} required />
        </div>
        <div className="field">
          <label htmlFor="goalDesc">Description</label>
          <textarea id="goalDesc" value={description} onChange={(e) => setDescription(e.target.value)} minLength={10} maxLength={2000} required rows={3} />
          <p className="hint">Be specific — the classifier uses this to judge relevance.</p>
        </div>
        {error && <p className="error-text">{error}</p>}
        <div className="row">
          <button className="button primary" type="submit" disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </button>
          <button className="button ghost" type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}