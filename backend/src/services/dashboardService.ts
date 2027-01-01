import { db } from '../db';
import { Role, Resource, hasPermission } from '../config/permissions';
const resources: Record<string, Resource> = {
  farmer: 'farmers',
  farm: 'farms',
  field: 'fields',
  crop: 'crops',
  crop_season: 'cropSeasons',
  harvest: 'harvests',
  inventory_item: 'inventory',
  supplier: 'suppliers',
  worker: 'workers',
  equipment: 'equipment',
  customer: 'customers',
  sale: 'sales',
  expense: 'expenses',
  task: 'tasks',
  payment: 'payments',
};
export const dashboardService = {
  async getStats(role: Role) {
    const { client, org } = db();
    const counts: Record<string, number> = {};
    const kinds = Object.keys(resources).filter((k) => hasPermission(role, resources[k], 'read'));
    const rows = await client.query(
      `SELECT kind,count(*) AS n,
    sum(CASE WHEN kind='sale' AND lower(body->>'status')<>'cancelled' THEN nullif(body->>'total_amount','')::numeric
     WHEN kind='expense' OR (kind='payment' AND lower(body->>'payment_status') IN ('completed','paid'))
     THEN (body->>'amount')::numeric END) AS amount
    FROM records WHERE org=$1 AND kind=ANY($2) GROUP BY kind`,
      [org, kinds],
    );
    const byKind = new Map(rows.rows.map((r) => [r.kind, r]));
    for (const k of kinds) counts[k === 'equipment' ? k : k + 's'] = Number(byKind.get(k)?.n || 0);
    const byCrop = kinds.includes('harvest')
      ? (
          await client.query(
            `
   SELECT c.body->>'name' AS name,sum((h.body->>'quantity')::numeric)::float8 AS yield
   FROM records h JOIN records s ON s.org=h.org AND s.kind='crop_season' AND s.id=h.body->>'crop_season_id'
   JOIN records c ON c.org=h.org AND c.kind='crop' AND c.id=s.body->>'crop_id'
   WHERE h.org=$1 AND h.kind='harvest' AND lower(h.body->>'unit')='kg'
   GROUP BY 1 ORDER BY 1`,
            [org],
          )
        ).rows
      : [];
    return {
      entityCounts: counts,
      summary: {
        expenses: Number(byKind.get('expense')?.amount || 0),
        receipts: Number(byKind.get('payment')?.amount || 0),
        totalRevenue: Number(byKind.get('sale')?.amount || 0),
        byCrop,
        totalHarvestQuantity: byCrop.reduce((sum, row) => sum + row.yield, 0),
        activeFarms: counts.farms,
        totalWorkers: counts.workers,
        totalEquipment: counts.equipment,
      },
    };
  },
};
