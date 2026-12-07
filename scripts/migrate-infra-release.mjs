/* Migration ciblée de Gaindé Infra, utilisable dans le terminal de l’ancien backend.
   Aucun secret n’est écrit sur disque ou affiché. Aucune application n’est redéployée. */
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
const appRequire = createRequire(path.join(process.cwd(), 'package.json'));
const { Client } = appRequire('pg');
const revision = 'edb13cd9643f38d430a8b2778c2823f2c1693cd0';
const manifest = {
  'prisma/schema.prisma': '51b26b17fca0cd021a142001db9218fdd7495ad37c99b8bfb316fec84fd0c893',
  'prisma/migrations/migration_lock.toml':
    '1db17a8d051aa136110736752c5e1f8b7ed92b6ea8e803112fbbe2497047c210',
  'prisma/migrations/20261008134000_init_contacts/migration.sql':
    '6b8991a3b073ebff48ab76ea38462bc1717141f9415bf03dfa746528b8abb115',
  'prisma/migrations/20261019170000_boutique_admin/migration.sql':
    'fef61a693b37b8ce1145e63b73b7582347ba37a35561b0154b1100f680a635b8',
  'prisma/migrations/20261021210000_customer_accounts/migration.sql':
    'd0500e70c4305f4de4e068be91c13b2ee1041b4724781c972a79fa1269815891',
  'prisma/migrations/20261021223000_customer_email_notifications/migration.sql':
    '18a3427e2f7eb1fa4c8569ab542b246030aa85e27ad0158339dab8dfa2d1b1e4',
  'prisma/migrations/20261022130000_stock_categories/migration.sql':
    'ae3b5a6254415b6836a471c79295cf64c8b787e17ae2d9c8867f6b163c4a83f4',
  'prisma/migrations/20261113090000_editorial/migration.sql':
    '07c5e8ffb85c0594b85fc95498711d3ee9d284aa79e427d2654a47c29c51e64b',
  'prisma/migrations/20261113160000_editorial_featured/migration.sql':
    'a13e86b11ec422e6cbfc57a8083a3ade9351a67ee01078fecb32dfa6c61b56a5',
  'prisma/migrations/20261124170000_admin_username_case_insensitive/migration.sql':
    '028322166cb87e9114ddfa86b20853d17e2679af168bee022025235580660d99',
  'prisma/migrations/20261124190000_product_preview_color/migration.sql':
    'aa59eb820d7c18657ce6eb547cb1ac00644d8eb9e58d70a00db018ae8ca3d2aa',
  'prisma/migrations/20261124191000_media_web_push/migration.sql':
    'a82c7a48860458ad46dbc697240713716ba3b0e99dbeef0db73add9b8dfb89e5',
  'prisma/migrations/20261127130000_product_flocking_price/migration.sql':
    'f675e57cd15dda6a6dbb46038cdf6fd9511e96750261b0e7a5dde68cb47caeb4',
  'prisma/migrations/20261203110000_infra_accounts/migration.sql':
    'eec9a0d8b595bfabb783e5055cb3a7665beda733a7b8967111eda14466bef0b7',
};
const migrations = [
  '20261008134000_init_contacts',
  '20261019170000_boutique_admin',
  '20261021210000_customer_accounts',
  '20261021223000_customer_email_notifications',
  '20261022130000_stock_categories',
  '20261113090000_editorial',
  '20261113160000_editorial_featured',
  '20261124170000_admin_username_case_insensitive',
  '20261124190000_product_preview_color',
  '20261124191000_media_web_push',
  '20261127130000_product_flocking_price',
  '20261203110000_infra_accounts',
];
const tables = [
  'infra_accounts',
  'infra_workspaces',
  'infra_sessions',
  'infra_reset_tokens',
  'mail_outbox',
];
class SafeError extends Error {}
let directory, client;
async function main() {
  const local = process.argv.includes('--local-test');
  if (!process.argv.includes('--backup-checked'))
    throw new SafeError('Vérifiez la sauvegarde récente avant de lancer avec --backup-checked.');
  const url = new URL(process.env.DATABASE_URL || '');
  if (!['postgres:', 'postgresql:'].includes(url.protocol))
    throw new SafeError('Connexion PostgreSQL requise.');
  if (local) {
    if (!['127.0.0.1', 'localhost'].includes(url.hostname) || !url.pathname.includes('test'))
      throw new SafeError('Base locale de test requise.');
  } else {
    if (url.hostname !== 'gaindesportif-postgres-uxa2ed' || url.pathname !== '/gaindesportif')
      throw new SafeError('Cible VPS différente : opération arrêtée.');
    if (!process.env.GAINDE_MIGRATION_PASSWORD)
      throw new SafeError('Mot de passe du rôle gainde_owner à saisir en privé dans le terminal.');
    url.username = 'gainde_owner';
    url.password = process.env.GAINDE_MIGRATION_PASSWORD;
  }
  delete process.env.GAINDE_MIGRATION_PASSWORD;
  const appRole = local ? 'gainde_infra_app_test' : 'gainde_app';
  const backupRole = local ? 'gainde_infra_backup_test' : 'gainde_backup';
  url.searchParams.set('schema', 'gainde_v1');
  client = new Client({
    connectionString: url.toString(),
    connectionTimeoutMillis: 10000,
    statement_timeout: 30000,
  });
  await client.connect();
  await client.query('SELECT pg_advisory_lock(3122026)');
  const identity = (await client.query('SELECT current_user AS role')).rows[0];
  if (!local && identity.role !== 'gainde_owner') throw new SafeError('Rôle propriétaire requis.');
  const history = (
    await client.query(
      'SELECT migration_name,checksum,finished_at,rolled_back_at FROM gainde_v1._prisma_migrations',
    )
  ).rows;
  if (
    history.length < migrations.length - 1 ||
    history.length > migrations.length ||
    new Set(history.map((entry) => entry.migration_name)).size !== history.length ||
    !migrations
      .slice(0, history.length)
      .every((name) => history.some((entry) => entry.migration_name === name))
  ) {
    throw new SafeError('Historique inattendu ou incomplet : aucune migration lancée.');
  }
  for (const entry of history) {
    const expected = manifest[`prisma/migrations/${entry.migration_name}/migration.sql`];
    if (!expected || entry.checksum !== expected || !entry.finished_at || entry.rolled_back_at)
      throw new SafeError('Empreinte ou état de l’historique inattendu : aucune migration lancée.');
  }
  for (const role of [appRole, backupRole])
    if (!(await client.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role])).rowCount)
      throw new SafeError('Rôle applicatif ou sauvegarde absent.');
  const protectedBefore = (
    await client.query(
      "SELECT has_schema_privilege($1,'gainde_v1','CREATE') AS ddl, has_table_privilege($1,'gainde_v1._prisma_migrations','INSERT,UPDATE,DELETE,TRUNCATE') AS writes",
      [appRole],
    )
  ).rows[0];
  if (protectedBefore.ddl || protectedBefore.writes)
    throw new SafeError('Privilèges applicatifs inattendus ; aucune migration lancée.');
  directory = await mkdtemp(path.join(tmpdir(), 'gainde-infra-migrations-'));
  for (const [file, checksum] of Object.entries(manifest)) {
    let content;
    if (local) {
      content = await readFile(file);
    } else {
      const response = await fetch(
        `https://raw.githubusercontent.com/gaindesportif/BackendGaindesportif/${revision}/${file}`,
        { redirect: 'error', signal: AbortSignal.timeout(20000) },
      );
      if (!response.ok) throw new SafeError('Téléchargement de la migration impossible.');
      content = Buffer.from(await response.arrayBuffer());
    }
    if (createHash('sha256').update(content).digest('hex') !== checksum)
      throw new SafeError('Empreinte de migration différente : opération arrêtée.');
    const destination = path.join(directory, file);
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, content, { mode: 0o600 });
  }
  const config = path.join(directory, 'prisma.config.ts');
  await writeFile(
    config,
    `import { defineConfig } from ${JSON.stringify(appRequire.resolve('prisma/config'))};\nexport default defineConfig({schema:'./prisma/schema.prisma',migrations:{path:'./prisma/migrations'},datasource:{url:process.env.DIRECT_URL}});\n`,
    { mode: 0o600 },
  );
  const result = spawnSync(
    process.execPath,
    [
      path.join(path.dirname(appRequire.resolve('prisma/config')), 'build/index.js'),
      'migrate',
      'deploy',
      '--config',
      config,
    ],
    {
      cwd: directory,
      env: { ...process.env, DIRECT_URL: url.toString(), DATABASE_URL: url.toString() },
      encoding: 'utf8',
      timeout: 120000,
      maxBuffer: 2 * 1024 * 1024,
    },
  );
  if (result.status !== 0)
    throw new SafeError(
      'Prisma n’a pas terminé la migration. Ne déployez pas les applications ; faites vérifier l’historique.',
    );
  await client.query('BEGIN');
  for (const table of tables)
    await client.query(
      `GRANT SELECT,INSERT,UPDATE,DELETE ON gainde_v1.${table} TO ${appRole}; GRANT SELECT ON gainde_v1.${table} TO ${backupRole}`,
    );
  for (const table of tables) {
    const rights = (
      await client.query(
        "SELECT (has_table_privilege($1,$3,'SELECT') AND has_table_privilege($1,$3,'INSERT') AND has_table_privilege($1,$3,'UPDATE') AND has_table_privilege($1,$3,'DELETE')) AS app, has_table_privilege($2,$3,'SELECT') AS backup, has_table_privilege($2,$3,'INSERT,UPDATE,DELETE,TRUNCATE') AS forbidden, pg_get_userbyid(relowner) IN ($1,$2) AS owned FROM pg_class WHERE oid=$3::regclass",
        [appRole, backupRole, 'gainde_v1.' + table],
      )
    ).rows[0];
    if (!rights.app || !rights.backup || rights.forbidden || rights.owned)
      throw new SafeError(
        'Droits des tables Infra et de la file d’e-mails à vérifier avant déploiement.',
      );
  }
  const protectedHistory = (
    await client.query(
      "SELECT has_schema_privilege($1,'gainde_v1','CREATE') AS ddl,has_table_privilege($1,'gainde_v1._prisma_migrations','INSERT,UPDATE,DELETE,TRUNCATE') AS writes",
      [appRole],
    )
  ).rows[0];
  if (protectedHistory.ddl || protectedHistory.writes)
    throw new SafeError('Le rôle applicatif a des privilèges de migration inattendus.');
  const schema = (
    await client.query(`
    SELECT
      EXISTS (
        SELECT 1 FROM pg_index
        WHERE indexrelid = to_regclass('gainde_v1.infra_workspaces_owner_id_key')
          AND indisunique AND indisvalid
      ) AS workspace,
      EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'gainde_v1.mail_outbox'::regclass
          AND conname = 'mail_outbox_account_scope_check' AND convalidated
      ) AS mail
  `)
  ).rows[0];
  if (!schema.workspace || !schema.mail)
    throw new SafeError('Le schéma attendu est incomplet ; ne pas déployer.');
  const count = (
    await client.query(
      'SELECT count(*)::int AS count FROM gainde_v1._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL',
    )
  ).rows[0].count;
  if (count !== migrations.length) throw new SafeError('Nombre de migrations inattendu.');
  await client.query('COMMIT');
  process.stdout.write(
    'MIGRATIONS_INFRA_OK : douze migrations présentes et droits Infra vérifiés.\n',
  );
}
main()
  .catch((error) => {
    process.stderr.write(
      (error instanceof SafeError
        ? error.message
        : 'Migration Infra non terminée : vérifier la connexion privée et les droits du propriétaire.') +
        '\n',
    );
    process.exitCode = 1;
  })
  .finally(async () => {
    if (client) await client.end().catch(() => {});
    if (directory) await rm(directory, { recursive: true, force: true });
  });
