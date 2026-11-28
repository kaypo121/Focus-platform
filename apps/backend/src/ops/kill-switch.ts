/**
 * Operational kill switch for the classifier.
 *
 *   pnpm --filter @focusguard/backend flags:kill-switch on
 *   pnpm --filter @focusguard/backend flags:kill-switch off
 *   pnpm --filter @focusguard/backend flags:kill-switch status
 *
 * Flipping the switch makes /classify return "uncertain" immediately while
 * manual rules and the local policy engine keep enforcing.
 */
import { loadConfig } from '../config/env';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { eq } from 'drizzle-orm';
import { platformFlags } from '../db/schema';

const KEY = 'classifier_kill_switch';

async function main(): Promise<void> {
  const command = (process.argv[2] ?? 'status').toLowerCase();
  const config = loadConfig();
  const client = postgres(config.DATABASE_URL, { max: 1, prepare: false });
  const db = drizzle(client);

  try {
    if (command === 'status') {
      const [row] = await db.select().from(platformFlags).where(eq(platformFlags.key, KEY)).limit(1);
      console.log(`${KEY} = ${row ? String(row.value) : `unset (env default: ${config.CLASSIFIER_KILL_SWITCH})`}`);
      return;
    }
    if (command !== 'on' && command !== 'off') {
      console.error('Usage: flags:kill-switch [on|off|status]');
      process.exit(2);
    }
    const value = command === 'on';
    await db
      .insert(platformFlags)
      .values({ key: KEY, value })
      .onConflictDoUpdate({ target: platformFlags.key, set: { value, updatedAt: new Date() } });
    console.log(`${KEY} = ${value}`);
  } finally {
    await client.end({ timeout: 5 });
  }
}

main().catch((error) => {
  console.error('Kill switch command failed:', error instanceof Error ? error.message : error);
  process.exit(1);
});
