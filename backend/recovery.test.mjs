import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import pg from 'pg';
import Redis from 'ioredis';

// Use only disposable fixtures. The restore database and legacy Redis DB must start empty.
const { DATABASE_URL, RESTORE_DATABASE_URL, LEGACY_REDIS_URL } = process.env;
if (!DATABASE_URL || !RESTORE_DATABASE_URL || !LEGACY_REDIS_URL || DATABASE_URL === RESTORE_DATABASE_URL)
  throw Error('Set separate disposable source and restore databases and an empty Redis database');
const source = new pg.Client({ connectionString: DATABASE_URL });
const target = new pg.Client({ connectionString: RESTORE_DATABASE_URL });
const redis = new Redis(LEGACY_REDIS_URL);
const backup = join(tmpdir(), 'agri-test-' + randomUUID() + '.jsonl');
function run(db, ...args) {
  execFileSync(process.execPath, args, { env: { ...process.env, DATABASE_URL: db }, stdio: 'pipe' });
}
try {
  await source.connect();
  await target.connect();
  assert.equal(await redis.dbsize(), 0);
  assert.equal((await target.query("SELECT to_regclass('public.organizations') AS t")).rows[0].t, null);
  run(DATABASE_URL, 'transfer.mjs', 'backup', backup);
  run(RESTORE_DATABASE_URL, 'migrate.mjs');
  run(RESTORE_DATABASE_URL, 'transfer.mjs', 'restore', backup);
  for (const table of [
    'records',
    'write_receipts',
    'record_parents',
    'events',
    'movements',
    'organizations',
    'links',
  ]) {
    const query = 'SELECT row_to_json(r)::text AS entry FROM ' + table + ' r ORDER BY 1';
    assert.deepEqual((await target.query(query)).rows, (await source.query(query)).rows);
  }
  const restored = await target.query('SELECT id,version,link_digest FROM accounts ORDER BY id');
  const old = await source.query('SELECT id,version FROM accounts ORDER BY id');
  assert.deepEqual(
    restored.rows,
    old.rows.map((a) => ({ ...a, version: a.version + 1, link_digest: null })),
  );
  const org = (
    await target.query("INSERT INTO organizations(name) VALUES('Empty fixture') RETURNING id")
  ).rows[0].id;
  await target.query('BEGIN');
  await target.query("SELECT set_config('agri.org',$1,true)", [org]);
  await target.query('SET LOCAL ROLE agrifarm_workspace');
  for (const table of ['records', 'accounts', 'events', 'links', 'movements', 'record_parents'])
    assert.equal((await target.query('SELECT 1 FROM ' + table)).rowCount, 0);
  await target.query('ROLLBACK');
  await redis.hset('farmer:991', { farmer_id: '991', name: 'Example' });
  await redis.sadd('farmers:index', '991');
  await redis.hset('farm:992', {
    farm_id: '992',
    name: 'Example farm',
    farmer_id: '991',
    total_area: '2',
  });
  await redis.sadd('farms:index', '992');
  const count = async () => (await target.query('SELECT 1 FROM records WHERE org=$1', [org])).rowCount;
  run(RESTORE_DATABASE_URL, 'transfer.mjs', 'redis', org);
  assert.equal(await count(), 0);
  run(RESTORE_DATABASE_URL, 'transfer.mjs', 'redis', org, '--apply');
  assert.equal(await count(), 2);
  assert.equal(
    (await target.query("SELECT member FROM links WHERE org=$1 AND label='farmer:991:farms'", [org]))
      .rows[0].member,
    '992',
  );
  console.log('Restore, session invalidation, row policies and Redis migration passed');
} finally {
  await source.end();
  await target.end();
  redis.disconnect();
}
