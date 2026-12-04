'use client';

import { useCallback, useEffect, useState } from 'react';
import type { FocusPlan, Goal, GoalPriority } from '@focusguard/contracts';
import { apiRequest, ApiError } from '@/lib/api';
import { useRequireAuth, AuthLoading } from '@/lib/require-auth';

const PRIORITIES: Array<{ value: GoalPriority; label: string }> = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'critical', label: 'Critical' },
];

export default function GoalsPage() {
  const authed = useRequireAuth();
  const [goals, setGoals] = useState<Goal[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<Goal | 'new' | null>(null);
  const [plan, setPlan] = useState<{ goal: Goal; plan: FocusPlan } | null>(null);
  const [planBusy, setPlanBusy] = useState<string | null>(null);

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

  async function generatePlan(goal: Goal) {
    setPlanBusy(goal.id);
    setError('');
    try {
      const result = await apiRequest<FocusPlan>('/goals/plan', {
        method: 'POST',
        body: {
          goalId: goal.id,
          title: goal.title,
          description: goal.description,
          expectedOutcome: goal.expectedOutcome ?? '',
          deadlineAt: goal.deadlineAt ?? null,
          priority: goal.priority ?? 'medium',
        },
      });
      setPlan({ goal, plan: result });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not generate plan.');
    } finally {
      setPlanBusy(null);
    }
  }

  return (
    <div className="stack">
      <div className="row between">
        <div>
          <h1>Goals</h1>
          <p className="muted">Define what you want to accomplish. FocusGuard uses this context for planning and classification.</p>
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
                <span className="pill">{goal.priority ?? 'medium'}</span>
              </div>
              <p className="muted small">{goal.description}</p>
              {goal.expectedOutcome ? <p className="small"><strong>Outcome:</strong> {goal.expectedOutcome}</p> : null}
              {goal.deadlineAt ? <p className="hint small">Deadline: {new Date(goal.deadlineAt).toLocaleString()}</p> : null}
              <div className="row" style={{ gap: 8, marginTop: 8 }}>
                <button className="button ghost sm" type="button" onClick={() => void generatePlan(goal)} disabled={planBusy === goal.id}>
                  {planBusy === goal.id ? 'Planning...' : 'Focus plan'}
                </button>
                <button className="button ghost sm" type="button" onClick={() => setEditing(goal)}>Edit</button>
                <button className="button ghost sm" type="button" onClick={() => void remove(goal.id)}>Delete</button>
              </div>
            </div>
          ))}
        </div>
      )}

      {plan && (
        <div className="card" role="dialog" aria-modal="true" aria-label="Focus plan">
          <div className="row between">
            <h2>Focus plan: {plan.goal.title}</h2>
            <button className="button ghost sm" type="button" onClick={() => setPlan(null)}>Close</button>
          </div>
          <p>{plan.plan.summary}</p>
          <p className="hint small">Recommended: {plan.plan.recommendedSessionMinutes} min sessions, {plan.plan.recommendedSessionsPerDay}/day, {plan.plan.suggestedBreakMinutes} min breaks.</p>
          <ul className="muted small">
            {plan.plan.taskBreakdown.map((step) => (
              <li key={step.title}><strong>{step.title}</strong> ({step.estimatedMinutes} min): {step.description}</li>
            ))}
          </ul>
          {plan.plan.warnings.length > 0 && (
            <div className="card">
              <strong>Warnings</strong>
              <ul className="muted small">{plan.plan.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
            </div>
          )}
        </div>
      )}

      {editing && (
        <GoalEditor
          goal={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={async () => { setEditing(null); await load(); }}
        />
      )}
    </div>
  );
}

function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function GoalEditor({ goal, onClose, onSaved }: { goal: Goal | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const [title, setTitle] = useState(goal?.title ?? '');
  const [description, setDescription] = useState(goal?.description ?? '');
  const [expectedOutcome, setExpectedOutcome] = useState(goal?.expectedOutcome ?? '');
  const [deadlineAt, setDeadlineAt] = useState(toLocalInput(goal?.deadlineAt));
  const [priority, setPriority] = useState<GoalPriority>((goal?.priority as GoalPriority) ?? 'medium');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const body = {
        title,
        description,
        expectedOutcome,
        deadlineAt: deadlineAt ? new Date(deadlineAt).toISOString() : null,
        priority,
      };
      if (goal) {
        await apiRequest(`/goals/${goal.id}`, { method: 'PATCH', body });
      } else {
        await apiRequest('/goals', { method: 'POST', body });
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
        <div className="field">
          <label htmlFor="goalOutcome">Expected outcome (optional)</label>
          <input id="goalOutcome" value={expectedOutcome} onChange={(e) => setExpectedOutcome(e.target.value)} maxLength={500} />
        </div>
        <div className="grid grid-2">
          <div className="field">
            <label htmlFor="goalDeadline">Deadline (optional)</label>
            <input id="goalDeadline" type="datetime-local" value={deadlineAt} onChange={(e) => setDeadlineAt(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="goalPriority">Priority</label>
            <select id="goalPriority" value={priority} onChange={(e) => setPriority(e.target.value as GoalPriority)}>
              {PRIORITIES.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
            </select>
          </div>
        </div>
        {error && <p className="error-text">{error}</p>}
        <div className="row">
          <button className="button primary" type="submit" disabled={busy}>{busy ? 'Saving...' : 'Save'}</button>
          <button className="button ghost" type="button" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </div>
  );
}
