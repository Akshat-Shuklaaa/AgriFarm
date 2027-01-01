import pg from 'pg';
import { readFileSync } from 'node:fs';
import 'dotenv/config';
if (!process.env.DATABASE_URL) throw Error('Set the migration DATABASE_URL');
const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
await c.connect();
try {
  await c.query(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
  console.log('Schema ready');
} finally {
  await c.end();
}
