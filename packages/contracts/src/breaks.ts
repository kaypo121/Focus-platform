import { z } from 'zod';

/**
 * Planned breaks (ADR-0015).
 *
 * A break plan is chosen before a session is committed ("5 minutes off after
 * every 25"). The server turns it into fixed windows inside the signed policy,
 * so a break is part of the commitment rather than a pause control: nothing in
 * a running session can add, move or end one.
 */

export const MIN_BREAK_FOCUS_MINUTES = 15;
export const MAX_BREAK_FOCUS_MINUTES = 120;
export const MIN_BREAK_MINUTES = 3;
export const MAX_BREAK_MINUTES = 30;
/** A break is only planned when at least this long remains after it, so a session never ends on a break. */
export const MIN_FOCUS_AFTER_BREAK_MINUTES = 5;
export const MAX_PLANNED_BREAKS = 40;

export const breakPlanSchema = z
  .object({
    focusMinutes: z.number().int().min(MIN_BREAK_FOCUS_MINUTES).max(MAX_BREAK_FOCUS_MINUTES),
    breakMinutes: z.number().int().min(MIN_BREAK_MINUTES).max(MAX_BREAK_MINUTES),
  })
  .strict();
export type BreakPlan = z.infer<typeof breakPlanSchema>;

export const BREAK_PRESETS: readonly BreakPlan[] = [
  { focusMinutes: 25, breakMinutes: 5 },
  { focusMinutes: 50, breakMinutes: 10 },
  { focusMinutes: 90, breakMinutes: 15 },
];

export type PlannedBreak = { startAt: string; endAt: string };

/** Fixed break windows for a session, oldest first. Pure: the same inputs always give the same windows. */
export function planBreaks(startAt: Date, endAt: Date, plan: BreakPlan): PlannedBreak[] {
  const startMs = startAt.getTime();
  const endMs = endAt.getTime();
  const focusMs = plan.focusMinutes * 60_000;
  const breakMs = plan.breakMinutes * 60_000;
  const tailMs = MIN_FOCUS_AFTER_BREAK_MINUTES * 60_000;
  const windows: PlannedBreak[] = [];
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return windows;
  for (let at = startMs + focusMs; windows.length < MAX_PLANNED_BREAKS && at + breakMs + tailMs <= endMs; at += focusMs + breakMs) {
    windows.push({ startAt: new Date(at).toISOString(), endAt: new Date(at + breakMs).toISOString() });
  }
  return windows;
}

/** Plain wording for a plan, used by the popup, the dashboard and the preview. */
export function breakPlanLabel(plan: BreakPlan | null | undefined): string {
  if (!plan) return 'No breaks';
  return `${plan.breakMinutes} min off after every ${plan.focusMinutes} min`;
}
