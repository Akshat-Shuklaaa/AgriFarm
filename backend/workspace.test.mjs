import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
const base = 'http://127.0.0.1:' + (process.env.PORT || 4000) + '/api';
const password = randomUUID();
async function call(route, status, headers = {}, body, method = body ? 'POST' : 'GET') {
  const res = await fetch(base + route, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  assert.equal(res.status, status, route + ' ' + JSON.stringify(json));
  return {
    data: json.data,
    cookie: res.headers.get('set-cookie')?.split(';')[0],
  };
}
import { readFileSync, existsSync } from 'node:fs';
const inbox = process.env.TEST_INBOX || '/tmp/agrifarm-inbox.jsonl';
async function activate(email, kind) {
  for (let i = 0; i < 100; i++) {
    const entry =
      existsSync(inbox) &&
      readFileSync(inbox, 'utf8')
        .trim()
        .split('\n')
        .reverse()
        .map((v) => JSON.parse(v))
        .find((row) => row.email === email && row.url.includes('#' + kind + '='));
    if (entry) {
      const body = { token: entry.url.split('=')[1], password };
      await call('/auth/redeem', 200, {}, body);
      await call('/auth/redeem', 400, {}, body);
      return;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw Error('No test email for ' + kind);
}
async function signup() {
  const email = randomUUID() + '@example.org';
  const data = {
    name: 'Test owner',
    organization: 'Test farm',
    email,
  };
  await call('/auth/register', 400, {}, { ...data, role: 'admin' });
  await call('/auth/register', 201, {}, data);
  await call('/auth/register', 201, {}, { ...data, email: email.toUpperCase() });
  await call('/auth/login', 401, {}, { email, password });
  await activate(email, 'verify');
  const result = await call('/auth/login', 200, {}, { email, password });
  return {
    headers: { cookie: result.cookie, 'X-CSRF-Token': result.data.csrfToken },
    id: result.data.user.id,
  };
}
const a = await signup(),
  b = await signup();
const before = (await call('/revision', 200, a.headers)).data;
await call('/farmers', 401);
await call('/farmers', 403, { cookie: a.headers.cookie }, { name: 'Test' });
const farmer = (await call('/farmers', 201, a.headers, { name: 'Test' })).data;
assert.notEqual((await call('/revision', 200, a.headers)).data, before);
await call('/farms', 400, b.headers, {
  name: 'Invalid',
  farmer_id: farmer.id,
  total_area: 1,
});
await call('/farmers/' + farmer.id, 404, b.headers);
await call('/farmers/' + farmer.id, 404, b.headers, { name: 'Wrong' }, 'PUT');
await call('/users/' + a.id, 404, b.headers);
assert.equal((await call('/farmers?search=test', 200, a.headers)).data.length, 1);
assert.equal((await call('/farmers', 200, b.headers)).data.length, 0);
const farm = await call('/farms', 201, a.headers, {
  name: 'West',
  farmer_id: farmer.id,
  total_area: 10,
});
assert.equal((await call('/dashboard/stats', 200, b.headers)).data.entityCounts.farms, 0);
assert.equal((await call('/dashboard/stats', 200, a.headers)).data.entityCounts.farms, 1);
assert.equal((await call('/audit-logs', 200, b.headers)).data.length, 0);
assert.ok((await call('/audit-logs', 200, a.headers)).data.length >= 2);
const email = randomUUID() + '@example.org';
const worker = (
  await call('/users', 201, a.headers, {
    email,
    name: 'Test worker',
    role: 'worker',
  })
).data;
await activate(email, 'invite');
const login = await call('/auth/login', 200, {}, { email, password });
const cookies = { cookie: login.cookie };
await call('/users', 403, cookies);
await call('/users/' + worker.id + '/status', 200, a.headers, { status: 'inactive' }, 'PATCH');
await call('/auth/me', 401, cookies);
await call(
  '/auth/recover',
  202,
  {},
  { email: (await call('/auth/me', 200, b.headers)).data.user.email },
);
await activate((await call('/auth/me', 200, b.headers)).data.user.email, 'reset');
await call('/auth/me', 401, b.headers);
const create = async (path, data) => (await call('/' + path, 201, a.headers, data)).data.id;
const farm_id = farm.data.id;
const field_id = await create('fields', { name: 'Meadow', farm_id, area: 3 });
const crop_id = await create('crops', { name: 'Barley' });
const season_id = await create('seasons', { name: 'Summer' });
const crop_season_id = await create('crop-seasons', { farm_id, field_id, season_id, crop_id });
const harvest_id = await create('harvests', { crop_season_id, field_id, quantity: 100 });
const customer_id = await create('customers', { name: 'Market' });
const sale = { harvest_id, customer_id, quantity: 60, unit_price: 2, total_amount: 120 };
const race = await Promise.all(
  [1, 2].map(() =>
    fetch(base + '/sales', {
      method: 'POST',
      headers: { ...a.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(sale),
    }),
  ),
);
assert.deepEqual(race.map((r) => r.status).sort(), [201, 400]);
const sale_id = (await race.find((r) => r.status === 201).json()).data.id;
const retryHeaders = { ...a.headers, 'Idempotency-Key': randomUUID() };
const received = await Promise.all(
  [1, 2].map(() => call('/payments', 201, retryHeaders, { sale_id, amount: 45 })),
);
assert.deepEqual(received[0].data, received[1].data);
await call('/payments', 409, retryHeaders, { sale_id, amount: 12 });
assert.equal((await call('/payments', 200, a.headers)).data.length, 1);
await call('/payments', 400, a.headers, { sale_id, amount: 76 });
await call('/sales/' + sale_id, 400, a.headers, { status: 'cancelled' }, 'PUT');
await call('/sales', 400, a.headers, { ...sale, quantity: 1, total_amount: 2, unit: 'litres' });
const supplier_id = await create('suppliers', { name: 'Co-op' });
const item = await create('inventory', {
  supplier_id,
  name: 'Lime',
  quantity: 10,
  unit: 'kg',
  category: 'Other',
});
await call('/workspace/stock/' + item, 409, a.headers, { delta: -11, reason: 'Usage' }, 'PATCH');
await call('/workspace/stock/' + item, 200, a.headers, { delta: -5, reason: 'Usage' }, 'PATCH');
assert.equal((await call('/workspace/stock/' + item, 200, a.headers)).data.length, 2);
assert.equal((await call('/workspace/alerts', 200, a.headers)).data.length, 2);
const water_source_id = await create('water-sources', { farm_id, source_type: 'Well' });
await create('irrigation', { water_source_id, field_id });
await create('soil-tests', { field_id, ph: 7, nitrogen: 1, phosphorus: 1, potassium: 1 });
const variety_id = await create('crop-varieties', { crop_id, variety_name: 'Early' });
await create('seeds', { inventory_item_id: item, crop_id, variety_id });
await create('fertilizers', { inventory_item_id: item, name: 'NPK' });
await create('pesticides', { inventory_item_id: item, name: 'Test' });
const worker_id = await create('workers', { farm_id, name: 'Alex' });
await create('attendance', { worker_id });
const equipment_id = await create('equipment', { farm_id, name: 'Pump' });
await create('maintenance', { equipment_id });
await create('worker-equipment', { equipment_id, worker_id });
for (const [kind, id] of Object.entries({
  farmer: farmer.id,
  customer: customer_id,
  supplier: supplier_id,
  worker: worker_id,
}))
  await create('phones/' + kind, { [kind + '_id']: id, phone: '0000000000' });
await create('expenses', { farm_id, name: 'Pumping', amount: 5, category: 'Fuel', date: '2026-07-01' });
await create('tasks', { worker_id, name: 'Water', date: '2026-07-02', status: 'Planned' });
const stats = (await call('/dashboard/stats', 200, a.headers)).data.summary;
assert.deepEqual(
  [stats.receipts, stats.expenses, stats.totalRevenue, stats.totalHarvestQuantity],
  [45, 5, 120, 100],
);
assert.equal((await call('/harvests', 200, a.headers)).data[0].available, 40);
const versioned = { ...a.headers, 'X-Record-Version': '1' };
await call('/farms/' + farm_id, 200, versioned, { name: 'East' }, 'PUT');
await call('/farms/' + farm_id, 409, versioned, { name: 'Stale' }, 'PUT');
const stream = await fetch(base + '/updates', {
  headers: a.headers,
  signal: AbortSignal.timeout(10000),
});
assert.equal(stream.status, 200);
const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
await reader.read();
await create('farmers', { name: 'Stream test' });
assert.match((await reader.read()).value, /refresh/);
await reader.cancel();
if (process.env.LOAD_TEST === 'yes') {
  const times = [];
  const start = performance.now();
  await Promise.all(
    Array.from({ length: 12 }, async () => {
      for (let i = 0; i < 15; i++) {
        const t = performance.now();
        await call(i % 2 ? '/dashboard/stats' : '/farms', 200, a.headers);
        times.push(performance.now() - t);
      }
    }),
  );
  times.sort((a, b) => a - b);
  console.log(
    'Local reads',
    times.length,
    '12 clients, p95 ms',
    Math.round(times[170]),
    'elapsed ms',
    Math.round(performance.now() - start),
  );
}
await call('/auth/logout', 200, a.headers, {});
await call('/auth/me', 401, a.headers);
console.log('Workspace tests passed');
