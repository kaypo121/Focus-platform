import { describe, expect, it } from 'vitest';
import { BREAK_PRESETS, breakPlanLabel, breakPlanSchema, planBreaks } from './breaks';

const at = (minutes: number) => new Date(Date.UTC(2026, 2, 1, 9, 0, 0) + minutes * 60_000);

describe('planBreaks', () => {
  it('places a break after each focus block', () => {
    const windows = planBreaks(at(0), at(90), { focusMinutes: 25, breakMinutes: 5 });
    expect(windows).toEqual([
      { startAt: at(25).toISOString(), endAt: at(30).toISOString() },
      { startAt: at(55).toISOString(), endAt: at(60).toISOString() },
    ]);
  });

  it('never ends a session on a break', () => {
    // The break at 25..30 leaves 5 minutes, which is the minimum; one more minute shorter and it is dropped.
    expect(planBreaks(at(0), at(35), { focusMinutes: 25, breakMinutes: 5 })).toHaveLength(1);
    expect(planBreaks(at(0), at(34), { focusMinutes: 25, breakMinutes: 5 })).toHaveLength(0);
  });

  it('plans nothing for a session shorter than one focus block', () => {
    expect(planBreaks(at(0), at(20), { focusMinutes: 25, breakMinutes: 5 })).toEqual([]);
  });

  it('keeps windows ordered, separate and inside the session', () => {
    for (const plan of BREAK_PRESETS) {
      const windows = planBreaks(at(0), at(480), plan);
      let previousEnd = at(0).getTime();
      for (const window of windows) {
        expect(Date.parse(window.startAt)).toBeGreaterThanOrEqual(previousEnd + plan.focusMinutes * 60_000 - 1);
        expect(Date.parse(window.endAt) - Date.parse(window.startAt)).toBe(plan.breakMinutes * 60_000);
        expect(Date.parse(window.endAt)).toBeLessThan(at(480).getTime());
        previousEnd = Date.parse(window.endAt);
      }
    }
  });

  it('is deterministic and ignores invalid dates', () => {
    const plan = { focusMinutes: 50, breakMinutes: 10 };
    expect(planBreaks(at(0), at(240), plan)).toEqual(planBreaks(at(0), at(240), plan));
    expect(planBreaks(new Date('nope'), at(60), plan)).toEqual([]);
  });
});

describe('break plan contract', () => {
  it('accepts every preset and rejects unreasonable plans', () => {
    for (const preset of BREAK_PRESETS) expect(breakPlanSchema.safeParse(preset).success).toBe(true);
    expect(breakPlanSchema.safeParse({ focusMinutes: 5, breakMinutes: 5 }).success).toBe(false);
    expect(breakPlanSchema.safeParse({ focusMinutes: 50, breakMinutes: 60 }).success).toBe(false);
    expect(breakPlanSchema.safeParse({ focusMinutes: 50, breakMinutes: 10, extra: 1 }).success).toBe(false);
  });

  it('describes a plan in plain words', () => {
    expect(breakPlanLabel({ focusMinutes: 25, breakMinutes: 5 })).toBe('5 min off after every 25 min');
    expect(breakPlanLabel(null)).toBe('No breaks');
  });
});
