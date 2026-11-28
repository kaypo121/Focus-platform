import { Global, Inject, Injectable, Module, type OnApplicationShutdown } from '@nestjs/common';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';
import { CONFIG, type AppConfig } from '../config/env';

export type Database = PostgresJsDatabase<typeof schema>;
export const DATABASE = 'DRIZZLE_DATABASE';
export const SQL_CLIENT = 'POSTGRES_CLIENT';

@Injectable()
export class DbService implements OnApplicationShutdown {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    @Inject(SQL_CLIENT) private readonly client: postgres.Sql,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    await this.client.end({ timeout: 5 });
  }
}

@Global()
@Module({
  providers: [
    {
      provide: SQL_CLIENT,
      inject: [CONFIG],
      useFactory: (config: AppConfig) =>
        postgres(config.DATABASE_URL, {
          max: config.NODE_ENV === 'test' ? 4 : 10,
          idle_timeout: 20,
          connect_timeout: 15,
          // Neon's pooled endpoint runs PgBouncer in transaction mode, which
          // does not support prepared statements.
          prepare: false,
          onnotice: () => undefined,
        }),
    },
    {
      provide: DATABASE,
      inject: [SQL_CLIENT],
      useFactory: (client: postgres.Sql) => drizzle(client, { schema }),
    },
    DbService,
  ],
  exports: [DATABASE, SQL_CLIENT, DbService],
})
export class DbModule {}
