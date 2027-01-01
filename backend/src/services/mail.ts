import { createHash, randomBytes } from 'node:crypto';
import { appendFile } from 'node:fs/promises';
import { pool } from '../db';
import { redis } from '../config/redis';
import { config } from '../config';
import bcrypt from 'bcryptjs';

const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const origin = process.env.APP_URL || 'http://localhost:3000';
const key = process.env.RESEND_API_KEY;
export async function recover(email: string) {
  await pool.query(
    `UPDATE accounts SET mail_due=now(),attempts=0 WHERE email=$1 AND status='active'
 AND mail_due IS NULL AND (expires IS NULL OR expires<now()+interval '29 minutes')`,
    [email.toLowerCase()],
  );
}
export async function redeem(token: string, password: string) {
  const active = await pool.query(
    "SELECT 1 FROM accounts WHERE link_digest=$1 AND expires>now() AND status='active'",
    [digest(token)],
  );
  if (!active.rowCount) return;
  const hash = await bcrypt.hash(password, 12);
  const row = (
    await pool.query(
      `UPDATE accounts SET verified_at=coalesce(verified_at,now()),password_hash=$2,
 version=version+1,updated_at=now(),link_digest=NULL,expires=NULL,mail_due=NULL WHERE link_digest=$1
 AND expires>now() AND status='active' RETURNING email`,
      [digest(token), hash],
    )
  ).rows[0];
  if (row) await redis.del('attempts:' + row.email);
  return row?.email;
}
async function sendNext() {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const a = (
      await c.query(`SELECT id,email,verified_at,password_hash FROM accounts WHERE mail_due<=now()
   AND status='active' ORDER BY mail_due FOR UPDATE SKIP LOCKED LIMIT 1`)
    ).rows[0];
    if (!a) {
      await c.query('COMMIT');
      return false;
    }
    const token = randomBytes(32).toString('hex');
    const mode = a.verified_at ? 'reset' : a.password_hash === 'invite' ? 'invite' : 'verify';
    const subject = {
      reset: 'Reset your AgriFarm password',
      invite: 'Join your AgriFarm team',
      verify: 'Verify your AgriFarm account',
    }[mode as 'reset' | 'invite' | 'verify'];
    const url = new URL(origin);
    url.hash = mode + '=' + token;
    const text =
      subject +
      '\n\nChoose your password within 30 minutes. This link works once.\n' +
      url.href +
      '\n\nIf you did not request this, ignore this email.';
    try {
      if (key) {
        const r = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
          body: JSON.stringify({ from: process.env.MAIL_FROM, to: [a.email], subject, text }),
          signal: AbortSignal.timeout(8000),
        });
        if (!r.ok) throw Error('Mail provider rejected request');
      } else {
        await appendFile(
          process.env.TEST_INBOX || '/tmp/agrifarm-inbox.jsonl',
          JSON.stringify({ email: a.email, url: url.href }) + '\n',
          { mode: 0o600 },
        );
      }
      await c.query(
        "UPDATE accounts SET link_digest=$2,expires=now()+interval '30 minutes',mail_due=NULL WHERE id=$1",
        [a.id, digest(token)],
      );
    } catch {
      console.error('Account mail failed. Check provider configuration.');
      await c.query(
        "UPDATE accounts SET attempts=attempts+1,mail_due=CASE WHEN attempts>=4 THEN NULL ELSE now()+interval '1 minute'*(attempts+1) END WHERE id=$1",
        [a.id],
      );
    }
    await c.query('COMMIT');
    return true;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}
export function startMail() {
  if (
    config.nodeEnv === 'production' &&
    (!key || !process.env.MAIL_FROM || !process.env.APP_URL || new URL(origin).protocol !== 'https:')
  )
    throw Error('HTTPS APP_URL, MAIL_FROM and RESEND_API_KEY required');
  if (key && !process.env.MAIL_FROM) throw Error('Set MAIL_FROM');
  async function tick() {
    let busy = false;
    try {
      busy = await sendNext();
    } catch {
      console.error('Mail queue unavailable');
    }
    setTimeout(tick, busy ? 100 : 1000).unref();
  }
  void tick();
}
