import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// These tests use their own table in the team's own database and never call an outside service.
// Start the database first: docker compose up -d upkeep-db (or let CI start it).
process.env.NODE_ENV = 'test';
process.env.NHTSA_OFFLINE = '1';
process.env.DYNAMO_TABLE = `garage_upkeep_test_${Date.now()}`;
process.env.DYNAMO_ENDPOINT ??= 'http://127.0.0.1:5620';

const SECRET = process.env.INTERNAL_SECRET ?? 'local-internal-secret';
let base = '';
let server: Server;

const call = (path: string, init: { method?: string; body?: unknown; tenant?: string; sub?: string; key?: string; secret?: string | null } = {}) =>
  fetch(`${base}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      'content-type': 'application/json',
      ...(init.secret !== null && { 'x-garage-internal': init.secret ?? SECRET }),
      'x-garage-tenant': init.tenant ?? 'northside',
      ...(init.sub && { 'x-garage-sub': init.sub }),
      ...(init.key && { 'idempotency-key': init.key }),
    },
    ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
  });

beforeAll(async () => {
  const { migrate } = await import('./db.js');
  const { app } = await import('./server.js');
  await migrate();
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => void server?.close());

describe('who may call', () => {
  it('refuses a call that does not carry the internal secret', async () => {
    expect((await call('/requests', { secret: null })).status).toBe(401);
    expect((await call('/requests', { secret: 'wrong' })).status).toBe(401);
  });
});

describe('service requests', () => {
  it('creates a request, lists it for its own business only, and counts it', async () => {
    const created = await call('/requests', { method: 'POST', tenant: 'sample-a', body: { vehicleId: 'v1', title: 'Squeaky brakes' } });
    expect(created.status).toBe(201);
    const mine = (await (await call('/requests', { tenant: 'sample-a' })).json()) as { rows: { title: string }[] };
    expect(mine.rows.map((r) => r.title)).toContain('Squeaky brakes');
    const theirs = (await (await call('/requests', { tenant: 'sample-b' })).json()) as { rows: unknown[] };
    expect(theirs.rows).toEqual([]);
    const stats = (await (await call('/requests/stats', { tenant: 'sample-a' })).json()) as { rows: { label: string; count: number }[] };
    expect(stats.rows.find((r) => r.label.toLowerCase().includes('request'))?.count ?? 0).toBeGreaterThan(0);
  });

  it('can list only the requests one person made', async () => {
    await call('/requests', { method: 'POST', tenant: 'sample-e', body: { vehicleId: 'v1', title: 'Mine alone' }, sub: 'ann' });
    await call('/requests', { method: 'POST', tenant: 'sample-e', body: { vehicleId: 'v1', title: 'Somebody elses' }, sub: 'bob' });
    const ann = (await (await call('/requests?requestedBy=ann', { tenant: 'sample-e' })).json()) as { rows: { title: string }[] };
    expect(ann.rows.map((r) => r.title)).toEqual(['Mine alone']);
    const all = (await (await call('/requests', { tenant: 'sample-e' })).json()) as { rows: unknown[] };
    expect(all.rows).toHaveLength(2);
  });

  it('says what is wrong with a request, field by field', async () => {
    const response = await call('/requests', { method: 'POST', body: { vehicleId: '', title: 'x' } });
    expect(response.status).toBe(422);
    const fields = ((await response.json()) as { problems: { field: string }[] }).problems.map((p) => p.field);
    expect(fields).toEqual(expect.arrayContaining(['vehicleId', 'title']));
  });

  it('creates one request when the same press arrives twice with the same key', async () => {
    const key = `key-${Date.now()}`;
    const body = { vehicleId: 'v1', title: 'Oil change' };
    const one = await call('/requests', { method: 'POST', tenant: 'sample-c', body, key });
    const two = await call('/requests', { method: 'POST', tenant: 'sample-c', body, key });
    expect(one.status).toBe(201);
    expect(two.status).toBe(201);
    expect(((await one.json()) as { request: { id: string } }).request.id).toBe(((await two.json()) as { request: { id: string } }).request.id);
    const all = (await (await call('/requests', { tenant: 'sample-c' })).json()) as { rows: unknown[] };
    expect(all.rows).toHaveLength(1);
  });

  it('refuses the same key with different values', async () => {
    const key = `key-diff-${Date.now()}`;
    await call('/requests', { method: 'POST', tenant: 'sample-d', body: { vehicleId: 'v1', title: 'First thing' }, key });
    const other = await call('/requests', { method: 'POST', tenant: 'sample-d', body: { vehicleId: 'v1', title: 'Something else' }, key });
    expect(other.status).toBe(409);
  });
});

describe('recalls', () => {
  it('uses the recorded answer when the outside service is switched off, and says so', async () => {
    const response = await call('/recalls?make=FORD&model=F-150&year=2013&first=3');
    const body = (await response.json()) as { rows: unknown[]; recorded: boolean };
    expect(body.recorded).toBe(true);
    expect(Array.isArray(body.rows)).toBe(true);
  });
});
