import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { verifyPayloadSignature } from '@focusguard/policy-schema';
import type {
  ActiveSessionResponse,
  AuthResponse,
  PrepareSessionResponse,
  StartSessionResponse,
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
});
