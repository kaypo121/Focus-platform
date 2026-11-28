import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { DATABASE, type Database } from '../../db/db.module';
import { devices, type Device } from '../../db/schema';

@Injectable()
export class DevicesRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async findById(id: string): Promise<Device | undefined> {
    const [row] = await this.db.select().from(devices).where(eq(devices.id, id)).limit(1);
    return row;
  }

  async findForUser(userId: string, id: string): Promise<Device | undefined> {
    const [row] = await this.db
      .select()
      .from(devices)
      .where(and(eq(devices.id, id), eq(devices.userId, userId)))
      .limit(1);
    return row;
  }

  async listForUser(userId: string): Promise<Device[]> {
    return this.db
      .select()
      .from(devices)
      .where(eq(devices.userId, userId))
      .orderBy(desc(devices.lastSeenAt), desc(devices.createdAt));
  }

  async upsert(input: {
    id: string;
    userId: string;
    type: string;
    name: string;
    browserVersion: string | null;
    publicKey: string | null;
  }): Promise<Device> {
    const [row] = await this.db
      .insert(devices)
      .values({ ...input, enforcementStatus: 'unknown' })
      .onConflictDoUpdate({
        target: devices.id,
        set: {
          name: input.name,
          browserVersion: input.browserVersion,
          publicKey: input.publicKey,
          updatedAt: new Date(),
        },
        // Only the owning user may update their own device row.
        setWhere: eq(devices.userId, input.userId),
      })
      .returning();
    if (!row) {
      throw new Error('Device id is already registered to another account');
    }
    return row;
  }

  async heartbeat(
    id: string,
    userId: string,
    input: {
      enforcementStatus: string;
      degradedReason: string | null;
      pendingEvents: number;
      lastSeenAt: Date;
    },
  ): Promise<Device | undefined> {
    const [row] = await this.db
      .update(devices)
      .set({ ...input, updatedAt: new Date() })
      .where(and(eq(devices.id, id), eq(devices.userId, userId)))
      .returning();
    return row;
  }
}
