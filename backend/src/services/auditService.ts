import { db } from '../db';
export const auditService = {
  async getLogs({ page = 1, limit = 20, action, entityType }: any) {
    const { org, client } = db();
    const where =
      " FROM events WHERE org=$1 AND ($2::text IS NULL OR body->>'action'=$2) AND ($3::text IS NULL OR body->>'entityType'=$3)";
    const args = [org, action, entityType];
    const total = Number((await client.query('SELECT count(*)' + where, args)).rows[0].count);
    const result = await client.query(
      'SELECT id,stamp,body' + where + ' ORDER BY id DESC LIMIT $4 OFFSET $5',
      [...args, limit, (page - 1) * limit],
    );
    return {
      data: result.rows.map((r) => ({
        ...r.body,
        id: r.id,
        timestamp: r.stamp,
      })),
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    };
  },
};
