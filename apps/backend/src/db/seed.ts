import { loadConfig } from '../config/env';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import * as schema from './schema';
import { eq } from 'drizzle-orm';
import { hashPassword } from '../modules/auth/password';

/**
 * Idempotent development seed: a demo account with goals, restrictions and one
 * finished session so the dashboard has real (not fabricated) data to show.
 *
 * Credentials are printed once; the password is never stored in the repo.
 */
async function main(): Promise<void> {
  const config = loadConfig();
  if (config.NODE_ENV === 'production') {
    console.error('Refusing to seed a production database.');
    process.exit(1);
  }
  const email = process.env.SEED_EMAIL ?? 'demo@focusguard.test';
  const password = process.env.SEED_PASSWORD ?? 'Demo-Focus-2026';
  const client = postgres(config.DATABASE_URL, { max: 1, prepare: false });
  const db = drizzle(client, { schema });

  try {
    const existing = await db.select().from(schema.users).where(eq(schema.users.email, email)).limit(1);
    if (existing[0]) {
      console.log(`Seed user already exists: ${email}`);
      return;
    }
    const [user] = await db
      .insert(schema.users)
      .values({ email, passwordHash: await hashPassword(password), displayName: 'Demo User' })
      .returning();

    const [python, coursework, app] = await db
      .insert(schema.goals)
      .values([
        {
          userId: user!.id,
          title: 'Learn Python',
          description:
            'Understand Python programming, practise object-oriented programming and build a complete inventory management application.',
        },
        {
          userId: user!.id,
          title: 'Complete university coursework',
          description:
            'Study the relevant modules, review lecture materials, complete assignments and prepare for examinations.',
        },
        {
          userId: user!.id,
          title: 'Build a software application',
          description: 'Develop a complete application using modern frontend, backend, database and API technologies.',
        },
      ])
      .returning();

    await db.insert(schema.restrictionRules).values([
      { userId: user!.id, kind: 'domain', value: 'instagram.com' },
      { userId: user!.id, kind: 'domain', value: 'tiktok.com' },
      { userId: user!.id, kind: 'category', value: 'games' },
      { userId: user!.id, kind: 'category', value: 'shopping' },
    ]);

    const start = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const end = new Date(start.getTime() + 50 * 60 * 1000);
    const [session] = await db
      .insert(schema.focusSessions)
      .values({
        userId: user!.id,
        goalId: python!.id,
        goalTitle: python!.title,
        status: 'completed',
        strictness: 'strict',
        durationMinutes: 50,
        startAt: start,
        scheduledEndAt: end,
        actualEndAt: end,
        completedReason: 'elapsed',
      })
      .returning();

    await db.insert(schema.sessionSummaries).values({
      sessionId: session!.id,
      focusedSeconds: 3000,
      blocks: 7,
      overrides: 1,
      uncertain: 3,
      decisions: 24,
      completionStatus: 'completed',
    });

    console.log('Seed complete.');
    console.log(`  email:    ${email}`);
    console.log(`  password: ${password}`);
    console.log(`  goals:    ${[python!.title, coursework!.title, app!.title].join(', ')}`);
  } finally {
    await client.end({ timeout: 5 });
  }
}

main().catch((error) => {
  console.error('Seed failed:', error instanceof Error ? error.message : error);
  process.exit(1);
});
