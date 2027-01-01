// Administrative tools for a frozen Redis source or offline PostgreSQL backup.
import { createReadStream, createWriteStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { finished } from 'node:stream/promises';
import { createHash } from 'node:crypto';
import pg from 'pg';
import Redis from 'ioredis';
import repos from './dist/repositories/index.js';
import validators from './dist/validation/schemas.js';
import 'dotenv/config';
const [mode, path, flag] = process.argv.slice(2);
if (!process.env.DATABASE_URL || !path || !['backup', 'restore', 'redis'].includes(mode))
  throw Error('Set DATABASE_URL. Use backup FILE, restore FILE, or redis ORG_UUID [--apply]');
const tables = [
  'organizations',
  'accounts',
  'records',
  'record_parents',
  'links',
  'movements',
  'events',
  'write_receipts',
];
const sequences = ['record_id', 'movements_id_seq', 'events_id_seq'];
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
const query = (...args) => client.query(...args);
const hash = createHash('sha256');
async function backup() {
  const stream = createWriteStream(path, { flags: 'wx', mode: 0o600 });
  await once(stream, 'open');
  async function write(row) {
    const line = JSON.stringify(row) + '\n';
    hash.update(line);
    if (!stream.write(line)) await once(stream, 'drain');
  }
  await write(['agrifarm', 1]);
  for (const t of tables) {
    await query('DECLARE rows_cursor CURSOR FOR SELECT row_to_json(x)::text AS line FROM ' + t + ' x');
    for (;;) {
      const { rows } = await query('FETCH 500 FROM rows_cursor');
      for (const r of rows) await write([t, r.line]);
      if (rows.length < 500) break;
    }
    await query('CLOSE rows_cursor');
  }
  for (const s of sequences)
    await write([s, (await query('SELECT last_value FROM ' + s)).rows[0].last_value]);
  stream.end(JSON.stringify(['sha256', hash.digest('hex')]) + '\n');
  await finished(stream);
}
async function restore() {
  // Only use a fresh, schema-initialized target. Keep FK and unique constraints active.
  await query('LOCK TABLE ' + tables.join(',') + ' IN ACCESS EXCLUSIVE MODE');
  for (const t of tables)
    if ((await query('SELECT 1 FROM ' + t + ' LIMIT 1')).rowCount)
      throw Error('Restore target must be empty');
  await query('ALTER TABLE records DISABLE TRIGGER USER');
  let end = false,
    header = false;
  const next = new Map();
  for await (const line of createInterface({ input: createReadStream(path) })) {
    if (end) throw Error('Extra backup data');
    const [t, data] = JSON.parse(line);
    if (t === 'sha256') {
      if (hash.digest('hex') !== data) throw Error('Checksum mismatch');
      end = true;
      continue;
    }
    hash.update(line + '\n');
    if (!header) {
      if (t !== 'agrifarm' || data !== 1) throw Error('Unsupported file');
      header = true;
      continue;
    }
    if (sequences.includes(t)) next.set(t, data);
    else if (tables.includes(t))
      await query(
        'INSERT INTO ' +
          t +
          ' OVERRIDING SYSTEM VALUE SELECT * FROM json_populate_record(NULL::' +
          t +
          ',$1)',
        [data],
      );
    else throw Error('Unexpected table');
  }
  if (!end || next.size !== sequences.length) throw Error('Incomplete backup');
  await query('ALTER TABLE records ENABLE TRIGGER USER');
  await query('UPDATE accounts SET version=version+1,link_digest=NULL,expires=NULL,mail_due=NULL');
  for (const [seq, n] of next) await query('SELECT setval($1,$2,true)', [seq, n]);
}
async function importRedis() {
  const org = path;
  if (!process.env.LEGACY_REDIS_URL)
    throw Error('Provide a read-only LEGACY_REDIS_URL for one organization');
  if (!(await query('SELECT id FROM organizations WHERE id=$1 FOR UPDATE', [org])).rowCount)
    throw Error('Target workspace not found');
  if ((await query('SELECT 1 FROM records WHERE org=$1 LIMIT 1', [org])).rowCount)
    throw Error('Workspace must be empty');
  const redis = new Redis(process.env.LEGACY_REDIS_URL, { maxRetriesPerRequest: 1 });
  try {
    const order =
      'farmer supplier customer crop season farm field soilTest waterSource irrigation cropVariety cropSeason harvest inventoryItem seed fertilizer pesticide worker attendance equipment maintenance workerEquipment sale payment farmerPhone supplierPhone workerPhone customerPhone'.split(
        ' ',
      );
    let max = 0,
      total = 0;
    for (const name of order) {
      const repo = repos[name + 'Repo'];
      const schema = validators['create' + name[0].toUpperCase() + name.slice(1) + 'Schema'];
      if (!repo || !schema) throw Error('Missing mapping for ' + name);
      const ids = new Set(await redis.smembers(repo.indexKey));
      let cursor = '0';
      do {
        const [next, keys] = await redis.scan(cursor, 'MATCH', repo.keyPrefix + '*', 'COUNT', 500);
        cursor = next;
        for (const key of keys) {
          const id = key.slice(repo.keyPrefix.length);
          if (!id.includes(':') && !ids.has(id) && (await redis.type(key)) === 'hash')
            throw Error('Unindexed source row ' + key);
        }
      } while (cursor !== '0');
      for (const id of ids) {
        if (!/^\d+$/.test(id) || !Number.isSafeInteger(Number(id)))
          throw Error('Invalid ID for ' + name);
        const row = await redis.hgetall(repo.getKey(id));
        if (!Object.keys(row).length || [row.id, row[repo.idField]].some((v) => v && v !== id))
          throw Error('Missing or inconsistent ' + repo.getKey(id));
        const data = schema.safeParse(row);
        if (!data.success)
          throw Error(
            'Validation failed for ' +
              repo.getKey(id) +
              ' ' +
              data.error.issues.map((i) => i.path.join('.')).join(','),
          );
        const body = { ...row, ...data.data, id, [repo.idField]: id };
        await query('INSERT INTO records VALUES($1,$2,$3,$4)', [org, repo.entityName, id, body]);
        max = Math.max(max, Number(id));
        total++;
      }
      console.log(name, ids.size);
    }
    await query(
      `INSERT INTO links SELECT org,parent_kind||':'||parent_id||':'||
 CASE WHEN kind LIKE '%_phone' THEN 'phones' WHEN kind='crop_variety' THEN 'varieties'
 WHEN kind='crop_season' AND parent_kind='crop' THEN 'seasons'
 WHEN kind IN ('attendance','maintenance','equipment') THEN kind ELSE kind||'s' END,id
 FROM record_parents WHERE org=$1 ON CONFLICT DO NOTHING`,
      [org],
    );
    if (flag === '--apply') {
      await query("SELECT setval('record_id',greatest($1,(SELECT last_value FROM record_id)),true)", [
        max,
      ]);
      await query('UPDATE organizations SET revision=revision+1 WHERE id=$1', [org]);
      await query('INSERT INTO events(org,body) VALUES($1,$2)', [
        org,
        { action: 'REDIS_IMPORT', entityType: 'workspace', details: { total } },
      ]);
    }
    console.log(total, flag === '--apply' ? 'imported' : 'validated, rolling back');
  } finally {
    redis.disconnect();
  }
}
await client.connect();
try {
  await query(mode === 'backup' ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
  if (mode === 'backup') await backup();
  else if (mode === 'restore') await restore();
  else await importRedis();
  await query(mode === 'redis' && flag !== '--apply' ? 'ROLLBACK' : 'COMMIT');
  console.log('Transfer complete');
} finally {
  await client.end();
}
