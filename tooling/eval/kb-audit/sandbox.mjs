import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// 仅启动私有目录中的 Unix 套接字，所有迁移限于此次新建的临时集群。
const dir = mkdtempSync('/tmp/kb-eval-');
const cluster = join(dir, 'db');
const pg = {
  ...process.env,
  PGHOST: dir,
  PGUSER: 'bench',
  PGDATABASE: 'postgres',
  PGPORT: '55439',
};
for (const key of ['PGSERVICE', 'PGHOSTADDR', 'PGOPTIONS', 'PGPASSWORD', 'PGSERVICEFILE'])
  delete pg[key];
const run = (program, args) =>
  execFileSync(program, args, { env: pg, stdio: ['ignore', 'ignore', 'inherit'] });
let started = false;
try {
  run('initdb', [
    '-D',
    cluster,
    '-U',
    'bench',
    '--auth-local=trust',
    '--auth-host=reject',
    '-E',
    'UTF8',
    '--locale=C',
  ]);
  run('pg_ctl', [
    '-D',
    cluster,
    '-l',
    join(dir, 'pg.log'),
    '-o',
    "-c listen_addresses='' -k " + dir + ' -p 55439',
    '-w',
    'start',
  ]);
  started = true;
  const migrations = 'packages/db/prisma/migrations';
  const scripts = readdirSync(migrations)
    .filter((name) => /^\d/.test(name))
    .sort();
  run('psql', [
    '-X',
    '-q',
    '-v',
    'ON_ERROR_STOP=1',
    ...scripts.flatMap((name) => ['-f', join(migrations, name, 'migration.sql')]),
  ]);
  const env = {
    ...pg,
    DATABASE_URL: 'postgresql://bench@localhost:55439/postgres?host=' + encodeURIComponent(dir),
    KB_AUDIT_SOCKET: dir,
  };
  const child = spawnSync(
    'node_modules/.bin/tsx',
    ['--tsconfig', 'apps/web/tsconfig.json', ...process.argv.slice(2)],
    { env, stdio: 'inherit' }
  );
  process.exitCode = child.status ?? 1;
} finally {
  if (started) run('pg_ctl', ['-D', cluster, '-m', 'fast', '-w', 'stop']);
  rmSync(dir, { recursive: true, force: true });
}
