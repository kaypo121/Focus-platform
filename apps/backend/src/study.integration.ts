import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { derivePublicKey, verifyPayloadSignature, type SessionPolicy } from '@focusguard/policy-schema';
import type {
  AuthResponse,
  ClassifyResponse,
  PrepareStudySessionResponse,
  StartSessionResponse,
  StudyHistoryResponse,
  StudyObjective,
  StudySessionReport,
  StudyStrategyResponse,
  StudyUnderstandingResponse,
} from '@focusguard/contracts';

/**
 * HTTP integration test for Study Focus Mode against the real Nest app + PostgreSQL.
 *
 * Requires DATABASE_URL with all migrations applied (docker compose up + pnpm
 * db:migrate). Mirrors api.integration.ts. Covers the properties that matter
 * most for this feature:
 *   - a natural-language objective becomes a structured understanding + strategy
 *   - AI-recommended restrictions are session-scoped and baked into the signed
 *     policy, and expire with the session (never written to standing rules)
 *   - a manual restriction always wins over any AI decision
 *   - content-aware YouTube handling (tutorial allowed, comedy blocked)
 *   - fixed-duration sessions cannot end early; task-completion sessions can
 *   - the completion report and study history reflect what happened
 */

process.env.NODE_ENV = 'test';
process.env.EMERGENCY_COOLDOWN_SECONDS = '0';
// Force the deterministic heuristic classifier so per-page decisions are
// reproducible without a running Ollama/OpenAI provider. process.loadEnvFile
// never overrides variables already present, so these win over .env.
process.env.CLASSIFIER_PROVIDER = 'heuristic';
process.env.CLASSIFIER_KILL_SWITCH = 'false';
process.env.CLASSIFIER_TIMEOUT_MS = '2000';

let app: INestApplication;
let api: ReturnType<typeof request>;

type Account = { token: string; userId: string; email: string; deviceId: string };

const DATABASE_PROMPT =
  'I need to study Database Management. I want to understand database normalization, ' +
  'learn 1NF, 2NF and 3NF, and practise SQL. My examination is in 2 days.';

async function register(): Promise<Account> {
  const email = `study-${crypto.randomUUID()}@example.com`;
  const res = await request(app.getHttpServer())
    .post('/api/v1/auth/register')
    .send({ email, password: 'Integration-Password-2026' })
    .expect(201);
  const body = res.body as AuthResponse;
  return { token: body.tokens.accessToken, userId: body.user.id, email, deviceId: '' };
}

function auth(account: Account): { Authorization: string } {
  return { Authorization: `Bearer ${account.token}` };
}

async function registerDevice(account: Account, name = 'Study Chrome'): Promise<string> {
  const res = await request(app.getHttpServer())
    .post('/api/v1/devices/register')
    .set(auth(account))
    .send({ type: 'chrome_extension', name })
    .expect(201);
  account.deviceId = res.body.id as string;
  return account.deviceId;
}

beforeAll(async () => {
  const { NestFactory } = await import('@nestjs/core');
  const { AppModule } = await import('./app.module');
  const { ApiExceptionFilter } = await import('./common/api-exception.filter');
  app = await NestFactory.create(AppModule, { logger: ['error', 'warn'] });
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new ApiExceptionFilter());
  await app.init();
  api = request(app.getHttpServer());
});

afterAll(async () => {
  await app?.close();
});

describe('Study Focus Mode journey', () => {
  it('understands an objective, plans a session, and enforces session-scoped restrictions', async () => {
    const account = await register();
    const headers = auth(account);
    const deviceId = await registerDevice(account);

    // 1. Natural language -> structured understanding.
    const understoodRes = await api
      .post('/api/v1/study/understanding')
      .set(headers)
      .send({ naturalLanguage: DATABASE_PROMPT, availableMinutesPerDay: 120 })
      .expect(200);
    const understood = understoodRes.body as StudyUnderstandingResponse;
    expect(understood.understanding.subject).toBe('Database Management');
    const objectives = understood.understanding.learningObjectives.join(' ').toLowerCase();
    expect(objectives).toContain('normali');
    expect(objectives).toContain('sql');
    expect(understood.understanding.deadlineAt).not.toBeNull();
    expect(understood.understanding.priority).toBe('high');
    expect(understood.understanding.recommendedRestrictions.length).toBeGreaterThan(0);
    // The heuristic default (no LLM configured) must be reported honestly.
    expect(understood.understanding.source).toBe('heuristic');
    expect(understood.degraded).toBe(true);

    // 2. Strategy generation from the understanding.
    const strategyRes = await api
      .post('/api/v1/study/strategy')
      .set(headers)
      .send({ understanding: understood.understanding, availableMinutesPerDay: 120 })
      .expect(200);
    const strategy = strategyRes.body as StudyStrategyResponse;
    expect(strategy.strategy.activities.length).toBeGreaterThanOrEqual(1);
    expect(strategy.strategy.focusSessionMinutes).toBeGreaterThanOrEqual(15);
    expect(strategy.strategy.warnings.join(' ').toLowerCase()).toContain('not proof of learning');

    // 3. Persist the objective, then list it back.
    const objectiveRes = await api
      .post('/api/v1/study/objectives')
      .set(headers)
      .send({ naturalLanguage: DATABASE_PROMPT, understanding: understood.understanding })
      .expect(201);
    const objective = objectiveRes.body as StudyObjective;
    expect(objective.subject).toBe('Database Management');
    expect(objective.recommendedRestrictions.length).toBeGreaterThan(0);

    const listRes = await api.get('/api/v1/study/objectives').set(headers).expect(200);
    expect((listRes.body.objectives as StudyObjective[]).map((o) => o.id)).toContain(objective.id);

    // 4. A standing manual restriction the user created themselves.
    const restrictionRes = await api
      .post('/api/v1/restrictions')
      .set(headers)
      .send({ kind: 'domain', value: 'instagram.com' })
      .expect(201);

    // 5. Prepare a strict, fixed-duration study session. The AI-recommended
    // streaming restriction is applied for this session only.
    const preparedRes = await api
      .post('/api/v1/study/sessions/prepare')
      .set(headers)
      .send({
        objectiveId: objective.id,
        durationMinutes: 5,
        strictness: 'strict',
        completionMode: 'fixed_duration',
        restrictionIds: [restrictionRes.body.id],
        extraRestrictions: [{ kind: 'category', value: 'streaming', label: 'Streaming', source: 'ai_recommended' }],
        learningResources: [{ value: 'study.example', label: 'Study docs' }],
        deviceId,
      })
      .expect(200);
    const prepared = preparedRes.body as PrepareStudySessionResponse;
    expect(prepared.session.status).toBe('configuring');
    expect(prepared.understanding?.subject).toBe('Database Management');
    expect(prepared.appliedRestrictions).toHaveLength(1);
    expect(prepared.learningResources).toEqual([
      { kind: 'domain', value: 'study.example', label: 'Study docs' },
    ]);
    const sessionId = prepared.session.id;

    // 6. Commit: the server signs an immutable policy snapshot.
    const startedRes = await api.post(`/api/v1/sessions/${sessionId}/start`).set(headers).send({}).expect(200);
    const started = startedRes.body as StartSessionResponse;
    expect(started.session.status).toBe('active');

    const { loadConfig } = await import('./config/env');
    const publicKey = derivePublicKey(loadConfig().signingPrivateKey);
    expect(verifyPayloadSignature(started.policy, started.signature, publicKey)).toBe(true);

    const policy = started.policy as unknown as SessionPolicy;
    // The saved manual rule (instagram.com) is in the policy.
    const instagramRule = policy.manualRules.find((rule) => rule.domains.includes('instagram.com'));
    expect(instagramRule).toBeDefined();
    // The AI-recommended streaming category was expanded into concrete domains
    // and baked into the same signed policy — no extra row was persisted.
    const streamingRule = policy.manualRules.find((rule) => rule.value === 'streaming');
    expect(streamingRule).toBeDefined();
    expect(streamingRule!.domains).toContain('netflix.com');
    // Learning resources configured before the session become session allow rules.
    expect(policy.sessionRules.allowDomains).toContain('study.example');

    // 7a. A manually blocked site is blocked regardless of AI.
    const instagram = await api
      .post('/api/v1/classify')
      .set(headers)
      .send({ sessionId, deviceId, signal: { url: 'https://www.instagram.com/explore', title: 'Instagram' } })
      .expect(201);
    expect((instagram.body as ClassifyResponse).decision).toBe('block');
    expect((instagram.body as ClassifyResponse).reasonCode).toBe('manual_block');

    // 7b. A session-scoped category restriction blocks a streaming site.
    const netflix = await api
      .post('/api/v1/classify')
      .set(headers)
      .send({ sessionId, deviceId, signal: { url: 'https://www.netflix.com/browse', title: 'Netflix' } })
      .expect(201);
    expect((netflix.body as ClassifyResponse).decision).toBe('block');
    expect((netflix.body as ClassifyResponse).reasonCode).toBe('manual_block');

    // 7c. A relevant educational resource stays accessible.
    const docs = await api
      .post('/api/v1/classify')
      .set(headers)
      .send({
        sessionId,
        deviceId,
        signal: { url: 'https://www.geeksforgeeks.org/normal-forms-in-dbms/', title: 'Normal Forms in DBMS' },
      })
      .expect(201);
    expect((docs.body as ClassifyResponse).decision).toBe('allow');

    // 7d. YouTube is evaluated per-video, not blocked wholesale.
    const ytTutorial = await api
      .post('/api/v1/classify')
      .set(headers)
      .send({
        sessionId,
        deviceId,
        signal: {
          url: 'https://www.youtube.com/watch?v=abc123def45',
          title: 'Database Normalization Tutorial',
          video: { videoId: 'abc123def45', title: 'Database Normalization Tutorial', channel: 'CS Classroom' },
        },
      })
      .expect(201);
    expect((ytTutorial.body as ClassifyResponse).decision).toBe('allow');

    const ytComedy = await api
      .post('/api/v1/classify')
      .set(headers)
      .send({
        sessionId,
        deviceId,
        signal: {
          url: 'https://www.youtube.com/watch?v=zzz999yyy88',
          title: 'Try Not To Laugh',
          video: { videoId: 'zzz999yyy88', title: 'Try Not To Laugh Compilation', channel: 'Funny Clips' },
        },
      })
      .expect(201);
    expect((ytComedy.body as ClassifyResponse).decision).toBe('block');

    // 7e. A configured learning resource is allowed deterministically, without an AI call.
    const learningResource = await api
      .post('/api/v1/classify')
      .set(headers)
      .send({
        sessionId,
        deviceId,
        signal: { url: 'https://study.example/database-normalization', title: 'Database normalization notes' },
      })
      .expect(201);
    expect((learningResource.body as ClassifyResponse).decision).toBe('allow');
    expect((learningResource.body as ClassifyResponse).reasonCode).toBe('session_rule_allow');

    // 8. Session-scoped restrictions never touch the standing restriction list.
    const standing = await api.get('/api/v1/restrictions').set(headers).expect(200);
    expect(standing.body.restrictions).toHaveLength(1);
    expect(standing.body.restrictions[0].value).toBe('instagram.com');

    // 9. Record a block event so the summary/report can count it.
    const event = {
      id: crypto.randomUUID(),
      sessionId,
      deviceId,
      type: 'page_decision',
      occurredAt: new Date().toISOString(),
      payload: { decision: 'block', reasonCode: 'manual_block', domain: 'instagram.com', confidence: 1 },
    };
    await api.post('/api/v1/activity/batch').set(headers).send({ events: [event] }).expect(200);

    // 10. A fixed-duration session cannot be ended before its end time.
    await api
      .post(`/api/v1/sessions/${sessionId}/complete`)
      .set(headers)
      .send({ deviceId, endedAt: new Date().toISOString(), reason: 'device_reported' })
      .expect(409);

    // 11. Emergency release (cooldown 0 in tests) unlocks the session and is signed.
    const release = await api
      .post(`/api/v1/sessions/${sessionId}/emergency-exit`)
      .set(headers)
      .send({ deviceId, reasonCategory: 'other', reason: 'Test cleanup release of the study session.' })
      .expect(200);
    expect(release.body.status).toBe('released');
    expect(release.body.session.status).toBe('unlocked');

    // 12. Completion report and study history reflect the session.
    const reportRes = await api.get(`/api/v1/study/sessions/${sessionId}/report`).set(headers).expect(200);
    const report = reportRes.body as StudySessionReport;
    expect(report.sessionId).toBe(sessionId);
    expect(report.completionMode).toBe('fixed_duration');
    expect(report.blocks).toBeGreaterThanOrEqual(1);
    expect(report.topBlockedDomains.map((d) => d.domain)).toContain('instagram.com');
    expect(report.startedAt).not.toBeNull();

    const historyRes = await api.get('/api/v1/study/history').set(headers).expect(200);
    const history = historyRes.body as StudyHistoryResponse;
    expect(history.objectives.map((o) => o.id)).toContain(objective.id);
    expect(history.sessions.map((s) => s.sessionId)).toContain(sessionId);
  });

  it('ends a task-completion session when the objective is reported done', async () => {
    const account = await register();
    const headers = auth(account);
    const deviceId = await registerDevice(account, 'Task Chrome');

    const understoodRes = await api
      .post('/api/v1/study/understanding')
      .set(headers)
      .send({ naturalLanguage: DATABASE_PROMPT, availableMinutesPerDay: 120 })
      .expect(200);
    const understanding = (understoodRes.body as StudyUnderstandingResponse).understanding;

    const preparedRes = await api
      .post('/api/v1/study/sessions/prepare')
      .set(headers)
      .send({
        understanding,
        durationMinutes: 15,
        completionMode: 'task_completion',
        maxDurationMinutes: 60,
        strictness: 'strict',
        restrictionIds: [],
        extraRestrictions: [],
        saveObjective: true,
        deviceId,
      })
      .expect(200);
    const prepared = preparedRes.body as PrepareStudySessionResponse;
    expect(prepared.session.completionMode).toBe('task_completion');
    expect(prepared.session.maxDurationMinutes).toBe(60);

    await api.post(`/api/v1/sessions/${prepared.session.id}/start`).set(headers).send({}).expect(200);

    // Reporting the objective done ends a task-completion session immediately.
    const doneRes = await api
      .post(`/api/v1/sessions/${prepared.session.id}/task-completion`)
      .set(headers)
      .send({ deviceId })
      .expect(200);
    expect(doneRes.body.completed).toBe(true);
    expect(doneRes.body.session.status).toBe('completed');
    expect(doneRes.body.session.completedReason).toBe('task_completed');

    // A retried report after completion is idempotent and keeps the same row.
    const duplicateDoneRes = await api
      .post(`/api/v1/sessions/${prepared.session.id}/task-completion`)
      .set(headers)
      .send({ deviceId })
      .expect(200);
    expect(duplicateDoneRes.body.completed).toBe(true);
    expect(duplicateDoneRes.body.session.id).toBe(prepared.session.id);
    expect(duplicateDoneRes.body.session.taskCompletedAt).toBe(doneRes.body.session.taskCompletedAt);

    const reportRes = await api
      .get(`/api/v1/study/sessions/${prepared.session.id}/report`)
      .set(headers)
      .expect(200);
    const report = reportRes.body as StudySessionReport;
    expect(report.status).toBe('completed');
    expect(report.completedReason).toBe('task_completed');
    expect(report.taskCompletedAt).not.toBeNull();
    expect(report.targetSeconds).toBe(60 * 60);
  });

  it('rejects invalid study-session input and isolates other users', async () => {
    const alice = await register();
    const aliceHeaders = auth(alice);
    const deviceId = await registerDevice(alice, 'Alice Study');

    // Neither a saved objective nor an inline understanding.
    await api
      .post('/api/v1/study/sessions/prepare')
      .set(aliceHeaders)
      .send({ durationMinutes: 5, strictness: 'strict', restrictionIds: [], extraRestrictions: [], deviceId })
      .expect(400);

    // Task-completion mode without a maximum duration is rejected.
    const understoodRes = await api
      .post('/api/v1/study/understanding')
      .set(aliceHeaders)
      .send({ naturalLanguage: DATABASE_PROMPT, availableMinutesPerDay: 120 })
      .expect(200);
    await api
      .post('/api/v1/study/sessions/prepare')
      .set(aliceHeaders)
      .send({
        understanding: (understoodRes.body as StudyUnderstandingResponse).understanding,
        durationMinutes: 5,
        completionMode: 'task_completion',
        strictness: 'strict',
        restrictionIds: [],
        extraRestrictions: [],
        deviceId,
      })
      .expect(400);

    // A different account cannot read Alice's study report.
    const preparedRes = await api
      .post('/api/v1/study/sessions/prepare')
      .set(aliceHeaders)
      .send({
        understanding: (understoodRes.body as StudyUnderstandingResponse).understanding,
        durationMinutes: 5,
        strictness: 'strict',
        restrictionIds: [],
        extraRestrictions: [],
        deviceId,
      })
      .expect(200);
    const aliceSessionId = (preparedRes.body as PrepareStudySessionResponse).session.id;

    const bob = await register();
    await api.get(`/api/v1/study/sessions/${aliceSessionId}/report`).set(auth(bob)).expect(404);

    // Clean up Alice's configuring session so it does not linger.
    await api.post(`/api/v1/sessions/${aliceSessionId}/start`).set(aliceHeaders).send({}).expect(200);
    await api
      .post(`/api/v1/sessions/${aliceSessionId}/emergency-exit`)
      .set(aliceHeaders)
      .send({ deviceId, reasonCategory: 'other', reason: 'Test cleanup release of the study session.' })
      .expect(200);
  });
});
