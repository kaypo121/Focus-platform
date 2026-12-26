import postgres from 'postgres';
import { loadEnvFiles } from '../config/env';

/**
 * Provisions the least-privilege application role's password and grants.
 *
 * Uses MIGRATION_DATABASE_URL (owning/admin connection) and never stores a
 * credential in tracked files: the password comes from APP_DATABASE_PASSWORD.
 * Role attributes (NOSUPERUSER, NOBYPASSRLS) and DML-only grants are enforced
 * here as well as in migration 0008, so this is safe to re-run.
 */
async function main(): Promise<void> {
  loadEnvFiles();
  const adminUrl = process.env.MIGRATION_DATABASE_URL?.trim();
  const role = process.env.APP_DATABASE_USER?.trim();
  const password = process.env.APP_DATABASE_PASSWORD;

  if (!adminUrl) {
    throw new Error('MIGRATION_DATABASE_URL is required to provision the application role.');
  }
  if (!role) {
    throw new Error('APP_DATABASE_USER is required to provision the application role.');
  }
  if (!/^[a-z_][a-z0-9_]{0,62}$/i.test(role)) {
    throw new Error('APP_DATABASE_USER must be a valid unquoted PostgreSQL identifier.');
  }
  if (!password || password.length < 12) {
    throw new Error('APP_DATABASE_PASSWORD must be at least 12 characters.');
  }

  const client = postgres(adminUrl, { max: 1, prepare: false });
  try {
    await client.begin(async (tx) => {
      const exists = await tx`select 1 from pg_roles where rolname = ${role}`;
      const [roleStmt] =
        exists.length === 0
          ? await tx`select format(
              'create role %I login nosuperuser nobypassrls nocreatedb nocreaterole password %L',
              ${role}::text, ${password}::text
            ) as stmt`
          : await tx`select format(
              'alter role %I with login nosuperuser nobypassrls nocreatedb nocreaterole password %L',
              ${role}::text, ${password}::text
            ) as stmt`;
      await tx.unsafe(roleStmt!.stmt);

      const statements = await Promise.all([
        tx`select format('revoke all on schema public from %I', ${role}::text) as stmt`,
        tx`select format('grant usage on schema public to %I', ${role}::text) as stmt`,
        tx`select format('revoke all on all tables in schema public from %I', ${role}::text) as stmt`,
        tx`select format(
          'grant select, insert, update, delete on all tables in schema public to %I', ${role}::text
        ) as stmt`,
        tx`select format(
          'grant usage, select on all sequences in schema public to %I', ${role}::text
        ) as stmt`,
        tx`select format(
          'alter default privileges in schema public grant select, insert, update, delete on tables to %I',
          ${role}::text
        ) as stmt`,
        tx`select format(
          'alter default privileges in schema public grant usage, select on sequences to %I',
          ${role}::text
        ) as stmt`,
      ]);
      for (const [row] of statements) {
        await tx.unsafe(row!.stmt);
      }

      const drizzleSchema = await tx`select 1 from information_schema.schemata where schema_name = 'drizzle'`;
      if (drizzleSchema.length > 0) {
        const [drizzleRevoke] = await tx`select format(
          'revoke all on schema drizzle from %I', ${role}::text
        ) as stmt`;
        await tx.unsafe(drizzleRevoke!.stmt);
      }
    });

    const [attrs] = await client`
      select rolname, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolcanlogin
      from pg_roles where rolname = ${role}
    `;
    if (!attrs || attrs.rolsuper || attrs.rolbypassrls || attrs.rolcreatedb || attrs.rolcreaterole) {
      throw new Error(`Application role ${role} has unsafe attributes.`);
    }
    console.log(
      `Provisioned application role ${attrs.rolname} (superuser=${attrs.rolsuper}, bypassrls=${attrs.rolbypassrls}).`,
    );
  } finally {
    await client.end({ timeout: 5 });
  }
}

main().catch((error) => {
  console.error('Role provisioning failed:', error instanceof Error ? error.message : error);
  process.exit(1);
});
