import { db } from '../db';
export interface PaginationOptions {
  page?: number;
  limit?: number;
  search?: string;
  searchFields?: string[];
  filter?: Record<string, string>;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

export interface DependencyCheck {
  setKey: string;
  errorMessage: string;
}

export interface RelSetOperation {
  key: string;
  member: string;
}

export class BaseRepository<T extends Record<string, any>> {
  constructor(
    public entityName: string,
    public keyPrefix: string,
    public indexKey: string,
    public idField: string = 'id',
  ) {}

  getKey(id: string | number): string {
    return `${this.keyPrefix}${id}`;
  }

  async exists(id: string | number): Promise<boolean> {
    return !!(await this.findById(id));
  }
  async findById(id: string | number): Promise<T | null> {
    const { client, org } = db();
    return (
      (
        await client.query('SELECT body FROM records WHERE org=$1 AND kind=$2 AND id=$3', [
          org,
          this.entityName,
          id,
        ])
      ).rows[0]?.body ?? null
    );
  }
  async findAll(
    options: PaginationOptions = {},
  ): Promise<{ data: T[]; total: number; page: number; limit: number }> {
    const page = Math.max(1, Number(options.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(options.limit) || 20));
    const offset = (page - 1) * limit;

    const { client, org } = db();
    const args: unknown[] = [org, this.entityName];
    let where = ' FROM records WHERE org=$1 AND kind=$2';
    for (const [key, value] of Object.entries(options.filter || {})) {
      if (value == null || value === '') continue;
      args.push(key, String(value));
      where += ' AND lower(body->>$' + (args.length - 1) + '::text)=lower($' + args.length + ')';
    }
    const term = options.search?.trim();
    if (term) {
      args.push(
        term.replace(/^#/, '').toLowerCase(),
        options.searchFields?.length ? ['id', ...options.searchFields] : null,
      );
      where += ` AND EXISTS (SELECT 1 FROM jsonb_each_text(body) e WHERE ($${args.length}::text[] IS NULL OR e.key=ANY($${args.length})) AND strpos(lower(e.value),$${args.length - 1})>0)`;
    }
    const total = Number((await client.query('SELECT count(*)' + where, args)).rows[0].count);
    const col = '(body->>$' + args.push(options.sortBy || 'id') + '::text)';
    const dir = options.sortOrder === 'desc' ? 'DESC' : 'ASC';
    const order = ` ORDER BY CASE WHEN ${col} ~ '^-?[0-9]+([.][0-9]+)?$' THEN ${col}::numeric END ${dir}, ${col} ${dir}, id`;
    const result = await client.query(
      'SELECT body' + where + order + ' LIMIT $' + args.push(limit) + ' OFFSET $' + args.push(offset),
      args,
    );
    if (this.entityName === 'harvest' && result.rowCount) {
      const amounts = await client.query(
        `SELECT body->>'harvest_id' AS lot,sum((body->>'quantity')::numeric) AS sold
       FROM records WHERE org=$1 AND kind='sale' AND body->>'harvest_id'=ANY($2)
       AND lower(body->>'status')<>'cancelled' GROUP BY 1`,
        [org, result.rows.map((row) => row.body.id)],
      );
      const sold = new Map(amounts.rows.map((a) => [a.lot, Number(a.sold)]));
      for (const row of result.rows)
        row.body.available = Number(
          (Number(row.body.quantity) - (sold.get(row.body.id) || 0)).toFixed(8),
        );
    }
    return { data: result.rows.map((r) => r.body), total, page, limit };
  }
  private async links(remove: RelSetOperation[], add: RelSetOperation[]) {
    const { client, org } = db();
    for (const r of remove)
      await client.query('DELETE FROM links WHERE org=$1 AND label=$2 AND member=$3', [
        org,
        r.key,
        r.member,
      ]);
    for (const r of add)
      await client.query('INSERT INTO links VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [
        org,
        r.key,
        r.member,
      ]);
  }

  async create(
    data: Record<string, any>,
    relationships: RelSetOperation[] = [],
    customId?: string,
  ): Promise<T> {
    const { client, org } = db();
    const id = customId || (await client.query("SELECT nextval('record_id') AS id")).rows[0].id;

    const cleanData: Record<string, string> = { [this.idField]: id };
    for (const [k, v] of Object.entries(data)) {
      if (v !== undefined && v !== null) {
        cleanData[k] = typeof v === 'object' ? JSON.stringify(v) : String(v);
      }
    }

    const body = { ...cleanData, _version: 1, id, [this.idField]: id };
    await client.query('INSERT INTO records VALUES($1,$2,$3,$4)', [org, this.entityName, id, body]);
    await this.links([], relationships);
    return body as unknown as T;
  }
  async update(
    id: string | number,
    data: Record<string, any>,
    relRemovals: RelSetOperation[] = [],
    relAdditions: RelSetOperation[] = [],
  ): Promise<T | null> {
    const existing = await this.findById(id);
    if (!existing) return null;

    const expected = db().expected;
    if (expected && expected !== String(existing._version || 1))
      throw Error('This record changed. Refresh before saving.');
    const cleanData: Record<string, string> = {};
    for (const [k, v] of Object.entries(data)) {
      if (v !== undefined && v !== null) {
        cleanData[k] = typeof v === 'object' ? JSON.stringify(v) : String(v);
      }
    }

    const { client, org } = db();
    delete cleanData.id;
    delete cleanData[this.idField];
    if (Object.keys(cleanData).length)
      await client.query(
        'UPDATE records SET body=body || $4::jsonb WHERE org=$1 AND kind=$2 AND id=$3',
        [org, this.entityName, id, { ...cleanData, _version: Number(existing._version || 1) + 1 }],
      );
    await this.links(relRemovals, relAdditions);
    return await this.findById(id);
  }

  async checkDependencies(id: string | number, checks: DependencyCheck[]): Promise<string | null> {
    for (const check of checks) {
      const count = (await this.getRelationMembers(check.setKey)).length;
      if (count > 0) {
        return check.errorMessage;
      }
    }
    return null;
  }

  async delete(
    id: string | number,
    relSetsToRemove: RelSetOperation[] = [],
    dependencyChecks: DependencyCheck[] = [],
  ): Promise<{ success: boolean; error?: string }> {
    const existing = await this.findById(id);
    if (!existing) {
      return { success: false, error: `${this.entityName} not found` };
    }

    if (dependencyChecks.length > 0) {
      const depError = await this.checkDependencies(id, dependencyChecks);
      if (depError) {
        return { success: false, error: depError };
      }
    }

    const { client, org } = db();
    await client.query('DELETE FROM records WHERE org=$1 AND kind=$2 AND id=$3', [
      org,
      this.entityName,
      id,
    ]);
    await this.links(relSetsToRemove, []);
    return { success: true };
  }
  async getRelationMembers(setKey: string): Promise<string[]> {
    const { client, org } = db();
    return (
      await client.query('SELECT member FROM links WHERE org=$1 AND label=$2', [org, setKey])
    ).rows.map((r) => r.member);
  }
}
