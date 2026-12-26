import { describe, expect, it } from 'vitest';
import { prepareSessionRequestSchema, sessionRestrictionSchema } from './sessions';

describe('session request contracts', () => {
  it('accepts learning resources and session-scoped restriction effects', () => {
    const parsed = prepareSessionRequestSchema.parse({
      goalId: '11111111-1111-4111-8111-111111111111',
      durationMinutes: 25,
      strictness: 'strict',
      deviceId: '22222222-2222-4222-8222-222222222222',
      learningResources: [
        { value: 'khanacademy.org' },
        { value: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', label: 'Lecture' },
      ],
      extraRestrictions: [
        { kind: 'domain', value: 'news.example' },
        { kind: 'page', value: 'platform.example/course/1', effect: 'allow' },
      ],
    });
    expect(parsed.learningResources).toEqual([
      { value: 'khanacademy.org', label: '' },
      { value: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', label: 'Lecture' },
    ]);
    expect(parsed.extraRestrictions[0]?.effect).toBe('block');
    expect(parsed.extraRestrictions[1]?.effect).toBe('allow');
  });

  it('does not allow a category or a page to be used as a learning-resource allow', () => {
    expect(
      sessionRestrictionSchema.safeParse({ kind: 'category', value: 'games', effect: 'allow' }).success,
    ).toBe(false);
    expect(
      sessionRestrictionSchema.safeParse({ kind: 'page', value: 'a.example/x', effect: 'block' }).success,
    ).toBe(false);
    expect(
      sessionRestrictionSchema.safeParse({ kind: 'page', value: 'a.example/x', effect: 'allow' }).success,
    ).toBe(true);
  });

  it('rejects empty learning resources and labels longer than the limit', () => {
    const base = {
      activity: { type: 'study', title: 'Study', description: 'Read notes.' },
      durationMinutes: 25,
      strictness: 'normal',
      deviceId: '22222222-2222-4222-8222-222222222222',
    };
    expect(
      prepareSessionRequestSchema.safeParse({ ...base, learningResources: [{ value: '   ' }] }).success,
    ).toBe(false);
    expect(
      prepareSessionRequestSchema.safeParse({
        ...base,
        learningResources: [{ value: 'docs.example', label: 'x'.repeat(121) }],
      }).success,
    ).toBe(false);
  });
});
