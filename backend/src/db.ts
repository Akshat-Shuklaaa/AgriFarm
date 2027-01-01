import { Pool, PoolClient } from 'pg';
import { AsyncLocalStorage } from 'node:async_hooks';
import './config';

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 5000,
});
export const context = new AsyncLocalStorage<{
  org: string;
  client: PoolClient;
  expected?: string;
}>();
export function db() {
  const state = context.getStore();
  if (!state) throw Error('Workspace required');
  return state;
}
