// Runs only in the one-off deploy container. The web container keeps its own DB role.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { Client } from 'pg';

const command = process.argv[2];
const url = new URL(process.env.GAINDE_MIGRATION_URL || 'postgresql://invalid');
const local = process.env.GAINDE_MIGRATION_TEST === '1';
const productionTarget =
  url.hostname === 'gaindesportif-postgres-uxa2ed' &&
  url.pathname === '/gaindesportif' &&
  url.username === 'gainde_owner';
const testTarget =
  ['localhost', '127.0.0.1'].includes(url.hostname) && url.pathname.endsWith('_test');
if (!['status', 'apply'].includes(command) || !(local ? testTarget : productionTarget)) {
  console.error('Migration refusée : action ou base inattendue.');
  process.exit(1);
}
url.searchParams.set('schema', 'gainde_v1');
const db = new Client({
  connectionString: url.toString(),
  connectionTimeoutMillis: 10000,
  statement_timeout: 30000,
});
const appRole = local ? 'gainde_infra_app_test' : 'gainde_app';
const backupRole = local ? 'gainde_infra_backup_test' : 'gainde_backup';

async function history() {
  const directories = await readdir('prisma/migrations', { withFileTypes: true });
  const names = directories
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const expected = new Map(
    await Promise.all(
      names.map(async (name) => {
        const sql = await readFile(`prisma/migrations/${name}/migration.sql`);
        return [name, createHash('sha256').update(sql).digest('hex')];
      }),
    ),
  );
  const { rows } = await db.query(
    'SELECT migration_name, checksum, finished_at, rolled_back_at FROM gainde_v1._prisma_migrations',
  );
  const applied = new Set();
  for (const row of rows) {
    if (
      !row.finished_at ||
      row.rolled_back_at ||
      applied.has(row.migration_name) ||
      row.checksum !== expected.get(row.migration_name)
    ) {
      throw new Error('Historique Prisma inattendu.');
    }
    applied.add(row.migration_name);
  }
  if (!names.slice(0, applied.size).every((name) => applied.has(name))) {
    throw new Error('Une migration historique manque.');
  }
  return names.length - applied.size;
}

async function verifyRoleSeparation() {
  const {
    rows: [roles],
  } = await db.query(
    `
    SELECT has_schema_privilege($1, 'gainde_v1', 'USAGE') AS app_read,
           has_schema_privilege($2, 'gainde_v1', 'USAGE') AS backup_read,
           has_schema_privilege($1, 'gainde_v1', 'CREATE') AS app_ddl,
           has_schema_privilege($2, 'gainde_v1', 'CREATE') AS backup_ddl,
           has_table_privilege($1, 'gainde_v1._prisma_migrations', 'INSERT,UPDATE,DELETE,TRUNCATE') AS history_write
  `,
    [appRole, backupRole],
  );
  if (
    !roles.app_read ||
    !roles.backup_read ||
    roles.app_ddl ||
    roles.backup_ddl ||
    roles.history_write
  ) {
    throw new Error('Droits des rôles PostgreSQL inattendus.');
  }
}

async function verifyTableAccess() {
  const { rows } = await db.query(
    `
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'gainde_v1' AND tablename <> '_prisma_migrations'
      AND (NOT has_table_privilege($1, format('%I.%I', schemaname, tablename), 'SELECT')
        OR NOT has_table_privilege($2, format('%I.%I', schemaname, tablename), 'SELECT')
        OR has_table_privilege($2, format('%I.%I', schemaname, tablename), 'INSERT,UPDATE,DELETE,TRUNCATE'))
  `,
    [appRole, backupRole],
  );
  if (rows.length) throw new Error('Droits applicatifs ou sauvegarde incomplets.');
}

try {
  await db.connect();
  await db.query('SELECT pg_advisory_lock(7122026)');
  await verifyRoleSeparation();
  const pending = await history();
  if (command === 'apply' && pending) {
    // Future tables created by the owner inherit the existing app and backup policy.
    await db.query(`
      ALTER DEFAULT PRIVILEGES IN SCHEMA gainde_v1 GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${appRole};
      ALTER DEFAULT PRIVILEGES IN SCHEMA gainde_v1 GRANT SELECT ON TABLES TO ${backupRole};
      ALTER DEFAULT PRIVILEGES IN SCHEMA gainde_v1 GRANT USAGE, SELECT ON SEQUENCES TO ${appRole};
      ALTER DEFAULT PRIVILEGES IN SCHEMA gainde_v1 GRANT SELECT ON SEQUENCES TO ${backupRole};
    `);
    const env = { ...process.env, DIRECT_URL: url.toString(), DATABASE_URL: url.toString() };
    delete env.GAINDE_MIGRATION_URL;
    const result = spawnSync(
      process.execPath,
      ['node_modules/prisma/build/index.js', 'migrate', 'deploy'],
      {
        env,
        stdio: 'ignore',
        timeout: 240000,
      },
    );
    if (result.status !== 0 || (await history()))
      throw new Error('Prisma migrate deploy a échoué.');
  }
  if (command === 'apply' || pending === 0) await verifyTableAccess();
  console.log(command === 'status' && pending ? 'MIGRATIONS_PENDING' : 'MIGRATIONS_OK');
} catch {
  console.error('Migration ou vérification PostgreSQL en échec. Déploiement interrompu.');
  process.exitCode = 1;
} finally {
  await db.end().catch(() => {});
}
