import { describe, expect, it } from 'vitest';
import { isWorkerRequest } from './messages';

/**
 * Runtime messages are the only channel from extension pages and content scripts
 * to the worker. A self-unlock message must never be a recognised request, even
 * if something tries to send one directly.
 */
describe('worker message validation', () => {
  const validStart = {
    type: 'startSession',
    goalId: 'goal-1',
    durationMinutes: 25,
    strictness: 'strict',
    restrictionIds: [],
  };

  it('accepts a valid start session with learning resources', () => {
    expect(
      isWorkerRequest({
        ...validStart,
        learningResources: [
          { value: 'khanacademy.org' },
          { value: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', label: 'Lecture' },
        ],
      }),
    ).toBe(true);
  });

  it('rejects malformed learning resource payloads', () => {
    expect(isWorkerRequest({ ...validStart, learningResources: 'khanacademy.org' })).toBe(false);
    expect(isWorkerRequest({ ...validStart, learningResources: [{ value: '' }] })).toBe(false);
    expect(isWorkerRequest({ ...validStart, learningResources: [{ value: 'x'.repeat(2049) }] })).toBe(false);
    expect(isWorkerRequest({ ...validStart, learningResources: [{ value: 'docs.example', label: 'x'.repeat(121) }] })).toBe(false);
    expect(
      isWorkerRequest({
        ...validStart,
        learningResources: Array.from({ length: 51 }, (_, i) => ({ value: `site${i}.example` })),
      }),
    ).toBe(false);
  });

  it('rejects the removed self-override message and any extension unlock message', () => {
    const overrideRequests = [
      {
        type: 'recordOverride',
        pageIdentity: 'news.example/article',
        url: 'https://news.example/article',
        domain: 'news.example',
      },
      {
        type: 'overrideBlock',
        pageIdentity: 'news.example/article',
      },
      {
        type: 'grantOverride',
        url: 'https://news.example/article',
      },
    ];
    for (const request of overrideRequests) {
      expect(isWorkerRequest(request)).toBe(false);
    }
  });

  it('rejects malformed messages instead of letting them reach handlers', () => {
    expect(isWorkerRequest(null)).toBe(false);
    expect(isWorkerRequest({})).toBe(false);
    expect(isWorkerRequest({ type: 'recordFeedback', pageIdentity: 'x' })).toBe(false);
    expect(isWorkerRequest({ ...validStart, durationMinutes: '25' })).toBe(false);
    expect(isWorkerRequest({ ...validStart, restrictionIds: [''] })).toBe(false);
    expect(isWorkerRequest({ ...validStart, restrictionIds: [123] })).toBe(false);
  });

  it('keeps feedback as a non-unlocking message', () => {
    expect(
      isWorkerRequest({
        type: 'recordFeedback',
        pageIdentity: 'news.example/article',
        url: 'https://news.example/article',
        domain: 'news.example',
        classifierDecision: 'block',
        userLabel: 'relevant',
      }),
    ).toBe(true);
  });
});
