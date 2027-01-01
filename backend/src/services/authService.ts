import bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';
import { redis } from '../config/redis';
import { db, pool } from '../db';
import { Role } from '../config/permissions';

export interface SafeUser {
  id: string;
  org: string;
  name: string;
  email: string;
  role: Role;
  status: 'active' | 'inactive';
}
const fields = 'id,org,name,email,role,status,verified_at,created_at,updated_at,last_login';
const secret = () => randomBytes(32).toString('hex');
type Input = { email: string; name: string; role?: Role };
export const authService = {
  async register(data: Input & { organization: string }) {
    const digest = 'unverified';
    await pool.query(
      `WITH workspace AS (INSERT INTO organizations(name) VALUES($1) RETURNING id)
   INSERT INTO accounts(org,name,email,password_hash,role,mail_due) SELECT id,$2,$3,$4,'admin',now() FROM workspace`,
      [data.organization, data.name, data.email.toLowerCase(), digest],
    );
  },
  async login(data: { email: string; password: string }, ip: string) {
    const email = data.email.trim().toLowerCase();
    const key = 'attempts:' + email;
    const attempts = Number(
      await redis.eval(
        "local n=redis.call('INCR',KEYS[1]);if n==1 then redis.call('EXPIRE',KEYS[1],900) end;return n",
        1,
        key,
      ),
    );
    if (attempts > 5) throw Error('Account temporarily locked');
    const row = (
      await pool.query(
        'SELECT ' +
          fields +
          ',password_hash,version,(SELECT name FROM organizations WHERE id=accounts.org) AS organization FROM accounts WHERE email=$1',
        [email],
      )
    ).rows[0];
    if (
      !row ||
      !row.verified_at ||
      row.status !== 'active' ||
      Buffer.byteLength(data.password) > 72 ||
      !(await bcrypt.compare(data.password, row.password_hash))
    )
      throw Error('Invalid email or password');
    const { password_hash, version, ...user } = row;
    const token = secret(),
      csrfToken = secret();
    await pool.query('UPDATE accounts SET last_login=now() WHERE id=$1', [user.id]);
    await redis.set(
      'session:' + token,
      JSON.stringify({ userId: user.id, version, csrfToken }),
      'EX',
      86400,
    );
    await redis.del(key);
    return { user, token, csrfToken };
  },
  async getSession(token: string) {
    const raw = await redis.get('session:' + token);
    return raw ? JSON.parse(raw) : null;
  },
  async logout(token: string, id: string) {
    await redis.del('session:' + token);
  },
  async createUser(data: Input) {
    const { org, client } = db();
    return (
      await client.query(
        'INSERT INTO accounts(org,name,email,password_hash,role,mail_due) VALUES($1,$2,$3,$4,$5,now()) RETURNING ' +
          fields,
        [org, data.name, data.email.toLowerCase(), 'invite', data.role || 'worker'],
      )
    ).rows[0];
  },
  async getUserById(id: string) {
    const { org, client } = db();
    return (await client.query('SELECT ' + fields + ' FROM accounts WHERE org=$1 AND id=$2', [org, id]))
      .rows[0];
  },
  async listUsers({ page = 1, limit = 20, role, status, search = '' }: any) {
    const { org, client } = db();
    const rows = (
      await client.query(
        'SELECT ' +
          fields +
          ` FROM accounts WHERE org=$1 AND ($2::text IS NULL OR role=$2)
    AND ($3::text IS NULL OR status=$3) AND concat(name,' ',email) ILIKE $4 ORDER BY created_at`,
        [org, role, status, '%' + search + '%'],
      )
    ).rows;
    return {
      data: rows.slice((page - 1) * limit, page * limit),
      page,
      limit,
      total: rows.length,
      totalPages: Math.ceil(rows.length / limit),
    };
  },
  updateUserRole(id: string, role: Role, actor: SafeUser | { id: string; name: string; role: string }) {
    return change(id, actor.id, 'role', role);
  },
  updateUserStatus(id: string, status: string, actor: { id: string; name: string; role: string }) {
    return change(id, actor.id, 'status', status);
  },
  deleteUser(id: string, actor: { id: string; name: string; role: string }) {
    return change(id, actor.id, 'delete');
  },
};
async function change(id: string, actor: string, field: 'role' | 'status' | 'delete', value?: string) {
  const { org, client } = db();
  if (id === actor) throw Error('Another administrator must manage your account');
  const result = await client.query(
    (field === 'delete'
      ? 'DELETE FROM accounts'
      : 'UPDATE accounts SET ' +
        field +
        '=$3,updated_at=now(),link_digest=NULL,expires=NULL,version=version+1') +
      ' WHERE org=$1 AND id=$2 AND id<>$' +
      (field === 'delete' ? 3 : 4) +
      ' RETURNING ' +
      fields,
    field === 'delete' ? [org, id, actor] : [org, id, value, actor],
  );
  if (!result.rowCount) throw Error('Account unavailable');
  return result.rows[0];
}
