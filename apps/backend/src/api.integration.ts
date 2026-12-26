import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { evaluateActivity } from '@focusguard/policy-engine';
import { verifyPayloadSignature, type SessionPolicy } from '@focusguard/policy-schema';
import { planBreaks } from '@focusguard/contracts';
import type {
  ActiveSessionResponse,
  AuthResponse,
  FocusSession,
  PrepareSessionResponse,
  StartSessionResponse,
  TaskCompletionResponse,
} from '@focusguard/contracts';

/**
 * HTTP integration test against the real Nest application and PostgreSQL.
 *
 * Requires DATABASE_URL with all migrations applied (docker compose up + pnpm
 * db:migrate). Runs serially. Covers the complete journey plus the properties
 * that matter most: signed policies verify, manual restrictions win, users
 * cannot touch each other's resources, and emergency release is signed.
 */

process.env.NODE_ENV = 'test';
process.env.EMERGENCY_COOLDOWN_SECONDS = '0';

let app: INestApplication;
let api: ReturnType<typeof request>;

type Account = { token: string; userId: string; email: string; deviceId: string };

async function register(): Promise<Account> {
  const email = `it-${crypto.randomUUID()}@example.com`;
  const res = await request(app.getHttpServer())
    .post('/api/v1/auth/register')
    .send({ email, password: 'Integration-Password-2026' })
    .expect(201);
  const body = res.body as AuthResponse;
  return { token: body.tokens.accessToken, userId: body.user.id, email, deviceId: '' };
}

async function auth(account: Account): Promise<{ Authorization: string }> {
  return { Authorization: `Bearer ${account.token}` };
}

beforeAll(async () => {
  const { NestFactory } = await import('@nestjs/core');
  const { AppModule } = await import('./app.module');
  const { ApiExceptionFilter } = await import('./common/api-exception.filter');
  app = await NestFactory.create(AppModule, { logger: ['error', 'warn'] });
  app.setGlobalPrefix('api/v1');
  // Mirror main.ts so AppError -> documented error envelope / status codes.
  app.useGlobalFilters(new ApiExceptionFilter());
  await app.init();
  api = request(app.getHttpServer());
});

afterAll(async () => {
  await app?.close();
});

describe('FocusGuard API journey', () => {
  it('registers, creates a goal and a device, then runs a signed session', async () => {
    const account = await register();
    const headers = await auth(account);

    const goalRes = await api
      .post('/api/v1/goals')
      .set(headers)
      .send({
        title: 'Learn Python',
        description: 'Learn Python programming and build an inventory application with object oriented design.',
      })
      .expect(201);
    const goalId = goalRes.body.id as string;

    const deviceRes = await api
      .post('/api/v1/devices/register')
      .set(headers)
      .send({ type: 'chrome_extension', name: 'Integration Chrome' })
      .expect(201);
    account.deviceId = deviceRes.body.id as string;

    const restrictionRes = await api
      .post('/api/v1/restrictions')
      .set(headers)
      .send({ kind: 'domain', value: 'instagram.com' })
      .expect(201);

    const prepared = await api
      .post('/api/v1/sessions/prepare')
      .set(headers)
      .send({
        goalId,
        durationMinutes: 5,
        strictness: 'strict',
        restrictionIds: [restrictionRes.body.id],
        deviceId: account.deviceId,
      })
      .expect(201);
    const preview = prepared.body as PrepareSessionResponse;
    expect(preview.preview.warnings.length).toBeGreaterThan(0);
    expect(preview.session.status).toBe('configuring');

    const started = await api
      .post(`/api/v1/sessions/${preview.session.id}/start`)
      .set(headers)
      .send({})
      .expect(200);
    const startBody = started.body as StartSessionResponse;

    expect(startBody.session.status).toBe('active');
    expect(startBody.policy.sessionId).toBe(preview.session.id);
    expect(startBody.policy.strictness).toBe('strict');

    // The policy signature must verify with the advertised signing key.
    const policyModule = await import('@focusguard/policy-schema');
    const { derivePublicKey } = policyModule;
    const configModule = await import('./config/env');
    const config = configModule.loadConfig();
    const publicKey = derivePublicKey(config.signingPrivateKey);
    expect(
      verifyPayloadSignature(startBody.policy, startBody.signature, publicKey),
    ).toBe(true);

    // Manual restriction wins over any classifier result.
    const manual = await api
      .post('/api/v1/classify')
      .set(headers)
      .send({
        sessionId: preview.session.id,
        deviceId: account.deviceId,
        signal: { url: 'https://www.instagram.com/explore', title: 'Instagram' },
      })
      .expect(201);
    expect(manual.body.decision).toBe('block');
    expect(manual.body.reasonCode).toBe('manual_block');

    // A relevant page for the goal is allowed.
    const relevant = await api
      .post('/api/v1/classify')
      .set(headers)
      .send({
        sessionId: preview.session.id,
        deviceId: account.deviceId,
        signal: { url: 'https://docs.python.org/3/tutorial/', title: 'The Python Tutorial' },
      })
      .expect(201);
    expect(relevant.body.decision).toBe('allow');

    // Events are ingested idempotently and rolled into the summary.
    const event = {
      id: crypto.randomUUID(),
      sessionId: preview.session.id,
      deviceId: account.deviceId,
      type: 'page_decision',
      occurredAt: new Date().toISOString(),
      payload: { decision: 'block', reasonCode: 'ai_irrelevant', domain: 'youtube.com', confidence: 0.9 },
    };
    const override = {
      id: crypto.randomUUID(),
      sessionId: preview.session.id,
      deviceId: account.deviceId,
      type: 'override_used',
      occurredAt: new Date().toISOString(),
      payload: { domain: 'youtube.com' },
    };
    const batch = await api.post('/api/v1/activity/batch').set(headers).send({ events: [event, override] }).expect(200);
    expect(batch.body.accepted).toBe(2);
    const duplicate = await api.post('/api/v1/activity/batch').set(headers).send({ events: [event] }).expect(200);
    expect(duplicate.body.duplicates).toBe(1);

    const summary = await api.get(`/api/v1/sessions/${preview.session.id}/summary`).set(headers).expect(200);
    expect(summary.body.blocks).toBe(1);
    // Overrides can be reviewed after the session (PRD FR-O4).
    expect(summary.body.overrides).toBe(1);
    expect(summary.body.overrideLog).toEqual([{ domain: 'youtube.com', at: override.occurredAt }]);

    // Active session carries the same signed policy.
    const active = await api
      .get('/api/v1/sessions/active')
      .query({ deviceId: account.deviceId })
      .set(headers)
      .expect(200);
    expect((active.body as ActiveSessionResponse).session?.status).toBe('active');

    // Emergency release requires a reason and is signed by the server.
    const release = await api
      .post(`/api/v1/sessions/${preview.session.id}/emergency-exit`)
      .set(headers)
      .send({ deviceId: account.deviceId, reasonCategory: 'safety', reason: 'A genuine safety issue at home.' })
      .expect(200);
    expect(release.body.status).toBe('released');
    expect(release.body.session.status).toBe('unlocked');
    const releasePayload = release.body.release.payload;
    expect(
      verifyPayloadSignature(releasePayload, release.body.release.signature, publicKey),
    ).toBe(true);

    // A forged release payload must not verify.
    expect(
      verifyPayloadSignature(
        { ...releasePayload, sessionId: crypto.randomUUID() },
        release.body.release.signature,
        publicKey,
      ),
    ).toBe(false);
  });

  it('isolates every user-owned resource', async () => {
    const alice = await register();
    const bob = await register();
    const aliceHeaders = await auth(alice);
    const bobHeaders = await auth(bob);

    const goal = await api
      .post('/api/v1/goals')
      .set(aliceHeaders)
      .send({ title: 'Alice goal', description: 'Alice private goal description for isolation tests.' })
      .expect(201);
    const device = await api
      .post('/api/v1/devices/register')
      .set(aliceHeaders)
      .send({ type: 'chrome_extension', name: 'Alice Chrome' })
      .expect(201);
    alice.deviceId = device.body.id;

    const prepared = await api
      .post('/api/v1/sessions/prepare')
      .set(aliceHeaders)
      .send({ goalId: goal.body.id, durationMinutes: 5, strictness: 'strict', restrictionIds: [], deviceId: device.body.id })
      .expect(201);
    await api.post(`/api/v1/sessions/${prepared.body.session.id}/start`).set(aliceHeaders).send({}).expect(200);

    // Bob cannot read Alice's session, goal, or classify against her session.
    await api.get(`/api/v1/sessions/${prepared.body.session.id}`).set(bobHeaders).expect(404);
    await api.get(`/api/v1/goals/${goal.body.id}`).set(bobHeaders).expect(404);
    await api
      .post('/api/v1/classify')
      .set(bobHeaders)
      .send({ sessionId: prepared.body.session.id, deviceId: alice.deviceId, signal: { url: 'https://example.com' } })
      .expect(404);
    // Bob cannot prepare a session bound to Alice's device.
    await api
      .post('/api/v1/sessions/prepare')
      .set(bobHeaders)
      .send({ goalId: goal.body.id, durationMinutes: 5, strictness: 'normal', restrictionIds: [], deviceId: alice.deviceId })
      .expect(404);
    // Bob cannot submit feedback for Alice's session.
    await api
      .post('/api/v1/feedback')
      .set(bobHeaders)
      .send({
        sessionId: prepared.body.session.id,
        pageIdentity: 'https://example.com/',
        url: 'https://example.com/',
        domain: 'example.com',
        classifierDecision: 'block',
        userLabel: 'relevant',
      })
      .expect(404);

    // Cleanup: release Alice's session and delete both accounts.
    await api
      .post(`/api/v1/sessions/${prepared.body.session.id}/emergency-exit`)
      .set(aliceHeaders)
      .send({ deviceId: alice.deviceId, reasonCategory: 'other', reason: 'Test cleanup release.' })
      .expect(200);
    await api
      .delete('/api/v1/account')
      .set(aliceHeaders)
      .send({ password: 'Integration-Password-2026', confirmation: 'DELETE' })
      .expect(204);
    await api
      .delete('/api/v1/account')
      .set(bobHeaders)
      .send({ password: 'Integration-Password-2026', confirmation: 'DELETE' })
      .expect(204);
    // The account is really gone.
    await api
      .post('/api/v1/auth/login')
      .send({ email: alice.email, password: 'Integration-Password-2026' })
      .expect(401);
  });

  it('builds planned breaks into the signed policy (ADR-0015)', async () => {
    const account = await register();
    const headers = await auth(account);
    const goal = await api
      .post('/api/v1/goals')
      .set(headers)
      .send({ title: 'Revise chemistry', description: 'Revise organic chemistry for the final exam next week.' })
      .expect(201);
    const device = await api
      .post('/api/v1/devices/register')
      .set(headers)
      .send({ type: 'chrome_extension', name: 'Break Chrome' })
      .expect(201);
    account.deviceId = device.body.id;

    // A plan that does not fit the session shape is refused.
    await api
      .post('/api/v1/sessions/prepare')
      .set(headers)
      .send({ goalId: goal.body.id, durationMinutes: 90, strictness: 'strict', restrictionIds: [], deviceId: device.body.id, breakPlan: { focusMinutes: 5, breakMinutes: 60 } })
      .expect(400);

    const prepared = await api
      .post('/api/v1/sessions/prepare')
      .set(headers)
      .send({ goalId: goal.body.id, durationMinutes: 90, strictness: 'strict', restrictionIds: [], deviceId: device.body.id, breakPlan: { focusMinutes: 25, breakMinutes: 5 } })
      .expect(201);
    expect(prepared.body.session.breakPlan).toEqual({ focusMinutes: 25, breakMinutes: 5 });
    expect(prepared.body.preview.warnings.join(' ')).toMatch(/2 planned breaks of 5 minutes/);

    const started = await api.post(`/api/v1/sessions/${prepared.body.session.id}/start`).set(headers).send({}).expect(200);
    const body = started.body as StartSessionResponse;
    const breaks = (body.policy as { breaks?: Array<{ startAt: string; endAt: string }> }).breaks ?? [];
    expect(breaks).toHaveLength(2);
    const startMs = Date.parse(body.policy.startAt as string);
    expect(Date.parse(breaks[0]!.startAt) - startMs).toBe(25 * 60_000);
    expect(Date.parse(breaks[0]!.endAt) - Date.parse(breaks[0]!.startAt)).toBe(5 * 60_000);
    expect(Date.parse(breaks[1]!.startAt) - startMs).toBe(55 * 60_000);

    // The windows are covered by the signature: moving one must not verify.
    const { derivePublicKey } = await import('@focusguard/policy-schema');
    const { loadConfig } = await import('./config/env');
    const publicKey = derivePublicKey(loadConfig().signingPrivateKey);
    expect(verifyPayloadSignature(body.policy, body.signature, publicKey)).toBe(true);
    const moved = { ...body.policy, breaks: [{ ...breaks[0]!, endAt: breaks[1]!.endAt }, breaks[1]] };
    expect(verifyPayloadSignature(moved, body.signature, publicKey)).toBe(false);

    // The same server-built policy reaches the extension through the active-session call.
    const active = await api.get('/api/v1/sessions/active').query({ deviceId: device.body.id }).set(headers).expect(200);
    expect((active.body as ActiveSessionResponse).policy).toEqual(body.policy);

    await api
      .post(`/api/v1/sessions/${prepared.body.session.id}/emergency-exit`)
      .set(headers)
      .send({ deviceId: device.body.id, reasonCategory: 'other', reason: 'Test cleanup release.' })
      .expect(200);

    // A session without a plan carries no breaks field at all.
    const plain = await api
      .post('/api/v1/sessions/prepare')
      .set(headers)
      .send({ goalId: goal.body.id, durationMinutes: 90, strictness: 'normal', restrictionIds: [], deviceId: device.body.id })
      .expect(201);
    expect(plain.body.session.breakPlan ?? null).toBeNull();
    const plainStarted = await api.post(`/api/v1/sessions/${plain.body.session.id}/start`).set(headers).send({}).expect(200);
    expect('breaks' in (plainStarted.body as StartSessionResponse).policy).toBe(false);

    await api
      .post(`/api/v1/sessions/${plain.body.session.id}/emergency-exit`)
      .set(headers)
      .send({ deviceId: device.body.id, reasonCategory: 'other', reason: 'Test cleanup release.' })
      .expect(200);
    await api
      .delete('/api/v1/account')
      .set(headers)
      .send({ password: 'Integration-Password-2026', confirmation: 'DELETE' })
      .expect(204);
  });

  it('keeps configured learning resources session-scoped and subordinate to manual blocks', async () => {
    const account = await register();
    const headers = await auth(account);
    const goal = await api
      .post('/api/v1/goals')
      .set(headers)
      .send({ title: 'Learn databases', description: 'Study database normalisation and practise SQL.' })
      .expect(201);
    const device = await api
      .post('/api/v1/devices/register')
      .set(headers)
      .send({ type: 'chrome_extension', name: 'Resources Chrome' })
      .expect(201);
    account.deviceId = device.body.id as string;
    const restriction = await api
      .post('/api/v1/restrictions')
      .set(headers)
      .send({ kind: 'domain', value: 'blocked.example' })
      .expect(201);

    // Invalid learning resources are rejected before a session is created.
    await api
      .post('/api/v1/sessions/prepare')
      .set(headers)
      .send({
        goalId: goal.body.id,
        durationMinutes: 30,
        strictness: 'strict',
        restrictionIds: [],
        learningResources: [{ value: 'not a valid link' }],
        deviceId: account.deviceId,
      })
      .expect(400);

    const prepared = await api
      .post('/api/v1/sessions/prepare')
      .set(headers)
      .send({
        goalId: goal.body.id,
        durationMinutes: 30,
        strictness: 'strict',
        restrictionIds: [restriction.body.id],
        learningResources: [
          { value: 'blocked.example', label: 'Conflicting resource' },
          { value: 'docs.example', label: 'Docs site' },
          { value: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', label: 'Lecture' },
          { value: 'https://platform.example/course/module-1', label: 'Module 1' },
        ],
        deviceId: account.deviceId,
      })
      .expect(201);
    const preview = prepared.body as PrepareSessionResponse;
    expect(preview.preview.learningResources).toEqual(
      expect.arrayContaining([
        { kind: 'domain', value: 'docs.example', label: 'Docs site' },
        { kind: 'page', value: 'youtube.com/watch?v=dQw4w9WgXcQ', label: 'Lecture' },
        { kind: 'page', value: 'platform.example/course/module-1', label: 'Module 1' },
        { kind: 'domain', value: 'blocked.example', label: 'Conflicting resource' },
      ]),
    );
    expect(preview.preview.learningResources).toHaveLength(4);
    expect(preview.preview.warnings.join(' ')).toMatch(/Manual restrictions still apply to Conflicting resource/);

    const started = await api
      .post(`/api/v1/sessions/${preview.session.id}/start`)
      .set(headers)
      .send({})
      .expect(200);
    const body = started.body as StartSessionResponse;
    const policy = body.policy as unknown as SessionPolicy;
    const configModule = await import('./config/env');
    const publicKey = (await import('@focusguard/policy-schema')).derivePublicKey(
      configModule.loadConfig().signingPrivateKey,
    );
    expect(verifyPayloadSignature(body.policy, body.signature, publicKey)).toBe(true);

    expect(policy.manualRules.some((rule) => rule.domains.includes('blocked.example'))).toBe(true);
    expect(policy.sessionRules.allowDomains).toContain('docs.example');
    expect(policy.sessionRules.allowDomains).not.toContain('blocked.example');
    expect(policy.sessionRules.allowPages).toEqual(
      expect.arrayContaining([
        { pageIdentity: 'youtube.com/watch?v=dQw4w9WgXcQ', label: 'Lecture' },
        { pageIdentity: 'platform.example/course/module-1', label: 'Module 1' },
      ]),
    );
    expect(policy.sessionRules.allowPages).toHaveLength(2);

    const now = new Date();
    const relevant = {
      decision: 'allow' as const,
      confidence: 0.99,
      category: 'educational',
      source: 'llm' as const,
      modelVersion: 'test-model',
    };
    // A manual block beats both the learning-resource allowlist and the AI.
    const manualWins = evaluateActivity(policy, now, {
      url: 'https://blocked.example/lecture',
      classification: relevant,
    });
    expect(manualWins.decision).toBe('block');
    expect(manualWins.reasonCode).toBe('manual_block');
    // Domain resources cover subdomains; page resources match only that page.
    expect(evaluateActivity(policy, now, { url: 'https://sub.docs.example/guide' }).reasonCode).toBe('session_rule_allow');
    expect(
      evaluateActivity(policy, now, { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }).reasonCode,
    ).toBe('session_rule_allow');
    expect(
      evaluateActivity(policy, now, { url: 'https://www.youtube.com/watch?v=other12345' }).decision,
    ).toBe('uncertain');
    expect(
      evaluateActivity(policy, now, { url: 'https://platform.example/course/module-1' }).reasonCode,
    ).toBe('session_rule_allow');
    expect(
      evaluateActivity(policy, now, { url: 'https://platform.example/course/module-2' }).decision,
    ).toBe('uncertain');

    // Feedback records a correction for future configuration but never changes this session's policy.
    await api
      .post('/api/v1/feedback')
      .set(headers)
      .send({
        sessionId: preview.session.id,
        pageIdentity: 'platform.example/course/module-2',
        url: 'https://platform.example/course/module-2',
        domain: 'platform.example',
        classifierDecision: 'block',
        userLabel: 'relevant',
      })
      .expect(201);
    const active = await api
      .get('/api/v1/sessions/active')
      .query({ deviceId: account.deviceId })
      .set(headers)
      .expect(200);
    expect((active.body as ActiveSessionResponse).policy).toEqual(body.policy);

    await api
      .post(`/api/v1/sessions/${preview.session.id}/emergency-exit`)
      .set(headers)
      .send({ deviceId: account.deviceId, reasonCategory: 'other', reason: 'Test cleanup release.' })
      .expect(200);

    // The next session starts clean: learning resources are never persisted.
    const next = await api
      .post('/api/v1/sessions/prepare')
      .set(headers)
      .send({
        goalId: goal.body.id,
        durationMinutes: 30,
        strictness: 'strict',
        restrictionIds: [],
        deviceId: account.deviceId,
      })
      .expect(201);
    const nextStarted = await api
      .post(`/api/v1/sessions/${next.body.session.id}/start`)
      .set(headers)
      .send({})
      .expect(200);
    const nextPolicy = (nextStarted.body as StartSessionResponse).policy as unknown as SessionPolicy;
    expect(nextPolicy.sessionRules).toEqual({ allowDomains: [] });

    await api
      .post(`/api/v1/sessions/${next.body.session.id}/emergency-exit`)
      .set(headers)
      .send({ deviceId: account.deviceId, reasonCategory: 'other', reason: 'Test cleanup release.' })
      .expect(200);
    await api
      .delete('/api/v1/account')
      .set(headers)
      .send({ password: 'Integration-Password-2026', confirmation: 'DELETE' })
      .expect(204);
  });

  it('restores the same active session with persisted task progress, breaks and no duplicate session', async () => {
    const account = await register();
    const headers = await auth(account);
    const goal = await api
      .post('/api/v1/goals')
      .set(headers)
      .send({ title: 'Revise graph algorithms', description: 'Study breadth-first and depth-first traversal for the exam.' })
      .expect(201);
    const device = await api
      .post('/api/v1/devices/register')
      .set(headers)
      .send({ type: 'chrome_extension', name: 'Restore Chrome' })
      .expect(201);
    account.deviceId = device.body.id as string;

    const prepared = await api
      .post('/api/v1/sessions/prepare')
      .set(headers)
      .send({
        goalId: goal.body.id,
        durationMinutes: 90,
        strictness: 'strict',
        completionMode: 'combined',
        maxDurationMinutes: 90,
        breakPlan: { focusMinutes: 25, breakMinutes: 5 },
        restrictionIds: [],
        deviceId: account.deviceId,
      })
      .expect(201);
    const preparedSession = prepared.body.session as FocusSession;
    expect(preparedSession.breakPlan).toEqual({ focusMinutes: 25, breakMinutes: 5 });

    const started = await api
      .post(`/api/v1/sessions/${preparedSession.id}/start`)
      .set(headers)
      .send({})
      .expect(200);
    const startedBody = started.body as StartSessionResponse;
    const initial = startedBody.session;
    const signedBreaks =
      (startedBody.policy as { breaks?: Array<{ startAt: string; endAt: string }> }).breaks ?? [];
    expect(signedBreaks).toHaveLength(2);

    // Navigating away and returning (or refreshing) reads the original session
    // and its committed timings, without starting anything.
    const secondRead = await api.get(`/api/v1/sessions/${initial.id}`).set(headers).expect(200);
    const restored = secondRead.body as FocusSession;
    expect(restored.id).toBe(initial.id);
    expect(restored.status).toBe('active');
    expect(restored.startAt).toBe(initial.startAt);
    expect(restored.scheduledEndAt).toBe(initial.scheduledEndAt);
    expect(restored.breakPlan).toEqual({ focusMinutes: 25, breakMinutes: 5 });
    expect(restored.taskCompletedAt).toBeNull();
    // The same fixed break windows come back out of the persisted session row.
    expect(
      planBreaks(new Date(restored.startAt!), new Date(restored.scheduledEndAt!), restored.breakPlan!),
    ).toEqual(signedBreaks);

    const active = await api.get('/api/v1/sessions/active').set(headers).expect(200);
    const activeBody = active.body as ActiveSessionResponse;
    expect(activeBody.session?.id).toBe(initial.id);
    expect(activeBody.policy).toEqual(startedBody.policy);

    // Starting another session while this one runs is refused: no duplicate session.
    await api
      .post('/api/v1/sessions/prepare')
      .set(headers)
      .send({
        goalId: goal.body.id,
        durationMinutes: 30,
        strictness: 'normal',
        restrictionIds: [],
        deviceId: account.deviceId,
      })
      .expect(409);

    // Reporting the objective done before half the committed time records the
    // completion but keeps the session active.
    const firstReport = await api
      .post(`/api/v1/sessions/${initial.id}/task-completion`)
      .set(headers)
      .send({ deviceId: account.deviceId })
      .expect(200);
    const firstBody = firstReport.body as TaskCompletionResponse;
    expect(firstBody.completed).toBe(false);
    expect(firstBody.session.id).toBe(initial.id);
    expect(firstBody.session.status).toBe('active');
    expect(firstBody.session.taskCompletedAt).not.toBeNull();

    // A repeated report (double click, retry or another tab) is harmless: same
    // session, same first timestamp, no second completion.
    const duplicateReport = await api
      .post(`/api/v1/sessions/${initial.id}/task-completion`)
      .set(headers)
      .send({ deviceId: account.deviceId })
      .expect(200);
    const duplicateBody = duplicateReport.body as TaskCompletionResponse;
    expect(duplicateBody.completed).toBe(false);
    expect(duplicateBody.session.id).toBe(initial.id);
    expect(duplicateBody.session.taskCompletedAt).toBe(firstBody.session.taskCompletedAt);

    // Reopening after a refresh restores the persisted completed-task state.
    const afterReport = await api.get(`/api/v1/sessions/${initial.id}`).set(headers).expect(200);
    const afterReportSession = afterReport.body as FocusSession;
    expect(afterReportSession.id).toBe(initial.id);
    expect(afterReportSession.status).toBe('active');
    expect(afterReportSession.taskCompletedAt).toBe(firstBody.session.taskCompletedAt);

    // Another account can neither read nor act on this session.
    const bob = await register();
    const bobHeaders = await auth(bob);
    const bobDevice = await api
      .post('/api/v1/devices/register')
      .set(bobHeaders)
      .send({ type: 'chrome_extension', name: 'Bob Chrome' })
      .expect(201);
    await api.get(`/api/v1/sessions/${initial.id}`).set(bobHeaders).expect(404);
    await api.get(`/api/v1/sessions/${initial.id}/summary`).set(bobHeaders).expect(404);
    await api
      .post(`/api/v1/sessions/${initial.id}/task-completion`)
      .set(bobHeaders)
      .send({ deviceId: bobDevice.body.id })
      .expect(404);
    await api
      .post(`/api/v1/sessions/${initial.id}/emergency-exit`)
      .set(bobHeaders)
      .send({ deviceId: bobDevice.body.id, reasonCategory: 'other', reason: 'Attempting to end another user session.' })
      .expect(404);

    await api
      .post(`/api/v1/sessions/${initial.id}/emergency-exit`)
      .set(headers)
      .send({ deviceId: account.deviceId, reasonCategory: 'other', reason: 'Test cleanup release for restored session.' })
      .expect(200);
    await api
      .delete('/api/v1/account')
      .set(headers)
      .send({ password: 'Integration-Password-2026', confirmation: 'DELETE' })
      .expect(204);
    await api
      .delete('/api/v1/account')
      .set(bobHeaders)
      .send({ password: 'Integration-Password-2026', confirmation: 'DELETE' })
      .expect(204);
  });

  it('finalizes an expired active session on read and allows a fresh session afterwards', async () => {
    const account = await register();
    const headers = await auth(account);
    const goal = await api
      .post('/api/v1/goals')
      .set(headers)
      .send({ title: 'Short revision block', description: 'A short fixed-duration revision session for expiry testing.' })
      .expect(201);
    const device = await api
      .post('/api/v1/devices/register')
      .set(headers)
      .send({ type: 'chrome_extension', name: 'Expiry Chrome' })
      .expect(201);
    account.deviceId = device.body.id as string;

    const prepared = await api
      .post('/api/v1/sessions/prepare')
      .set(headers)
      .send({
        goalId: goal.body.id,
        durationMinutes: 5,
        strictness: 'strict',
        restrictionIds: [],
        deviceId: account.deviceId,
      })
      .expect(201);
    const sessionId = prepared.body.session.id as string;
    await api.post(`/api/v1/sessions/${sessionId}/start`).set(headers).send({}).expect(200);

    const realNow = Date.now();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(realNow + 6 * 60_000);

      // Reading the session after its committed end time finalizes it server-side.
      const detail = await api.get(`/api/v1/sessions/${sessionId}`).set(headers).expect(200);
      const expired = detail.body as FocusSession;
      expect(expired.id).toBe(sessionId);
      expect(expired.status).toBe('completed');
      expect(expired.completedReason).toBe('elapsed');
      expect(expired.actualEndAt).not.toBeNull();

      const summary = await api.get(`/api/v1/sessions/${sessionId}/summary`).set(headers).expect(200);
      expect(summary.body.completionStatus).toBe('completed');

      const active = await api.get('/api/v1/sessions/active').set(headers).expect(200);
      expect((active.body as ActiveSessionResponse).session).toBeNull();

      // The expired session no longer blocks preparing a new one after returning.
      const fresh = await api
        .post('/api/v1/sessions/prepare')
        .set(headers)
        .send({
          goalId: goal.body.id,
          durationMinutes: 5,
          strictness: 'strict',
          restrictionIds: [],
          deviceId: account.deviceId,
        })
        .expect(201);
      expect(fresh.body.session.id).not.toBe(sessionId);
      expect(fresh.body.session.status).toBe('configuring');
    } finally {
      vi.useRealTimers();
    }

    await api
      .delete('/api/v1/account')
      .set(headers)
      .send({ password: 'Integration-Password-2026', confirmation: 'DELETE' })
      .expect(204);
  });
});
