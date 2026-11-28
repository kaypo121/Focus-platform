import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DATABASE, type Database } from '../../db/db.module';
import { platformFlags } from '../../db/schema';

/**
 * Runtime feature flags. The classifier kill switch can be flipped without a
 * redeploy via `pnpm --filter @focusguard/backend flags:kill-switch on`.
 * Values are cached for a few seconds to avoid a query per navigation.
 */
@Injectable()
export class FlagsService {
  private cache = new Map<string, { value: unknown; expiresAt: number }>();

  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async getBoolean(key: string, fallback: boolean): Promise<boolean> {
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > Date.now()) return Boolean(cached.value);

    const [row] = await this.db.select().from(platformFlags).where(eq(platformFlags.key, key)).limit(1);
    const value = row ? Boolean(row.value) : fallback;
    this.cache.set(key, { value, expiresAt: Date.now() + 5_000 });
    return value;
  }

  async setBoolean(key: string, value: boolean, updatedBy: string): Promise<void> {
    await this.db
      .insert(platformFlags)
      .values({ key, value })
      .onConflictDoUpdate({ target: platformFlags.key, set: { value, updatedAt: new Date() } });
    this.cache.delete(key);
    void updatedBy;
  }

  async list(): Promise<Array<{ key: string; value: unknown; updatedAt: string }>> {
    const rows = await this.db.select().from(platformFlags);
    return rows.map((row) => ({ key: row.key, value: row.value, updatedAt: row.updatedAt.toISOString() }));
  }
}
