import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { checkAnswer, compareRoutes, type OpenApi } from '@garage/subgraph-kit';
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

/** A date this many days away or the first weekday after it, as 2026-12-21. */
const weekday = (daysAway: number, want: 'weekday' | 'saturday' = 'weekday') => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + daysAway);
  while (want === 'weekday' ? [0, 6].includes(d.getUTCDay()) : d.getUTCDay() !== 6) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

describe('booking a service day', () => {
  const book = (tenant: string, day: string, title = 'Oil change') => call('/requests', { method: 'POST', tenant, body: { vehicleId: 'v1', title, preferredDay: day, booking: true } });
  const problemOf = async (response: Response) => JSON.stringify(await response.json());

  it('books a weekday in the next 60 days, and the request is scheduled for that day', async () => {
    const day = weekday(3);
    const response = await book('book-a', day);
    expect(response.status).toBe(201);
    const { request } = (await response.json()) as { request: { status: string; scheduledFor: string } };
    expect(request).toMatchObject({ status: 'scheduled', scheduledFor: day });
  });

  it('refuses today, a weekend, a day too far away, a date that does not exist, and no day at all', async () => {
    expect(await problemOf(await book('book-b', new Date().toISOString().slice(0, 10)))).toContain('from tomorrow');
    expect(await problemOf(await book('book-b', weekday(3, 'saturday')))).toContain('Monday to Friday');
    expect(await problemOf(await book('book-b', weekday(80)))).toContain('60 days');
    expect(await problemOf(await book('book-b', '2026-02-31'))).toContain('not a real date');
    expect(await problemOf(await book('book-b', ''))).toContain('Pick the day');
  });

  it('keeps three bookings a day, and says the day is full', async () => {
    const day = weekday(5);
    for (const title of ['One', 'Two', 'Three']) expect((await book('book-c', day, title)).status).toBe(201);
    const fourth = await book('book-c', day, 'Four');
    expect(fourth.status).toBe(422);
    expect(await problemOf(fourth)).toContain('That day is full');
    // Another business has its own days.
    expect((await book('book-d', day, 'Other business')).status).toBe(201);
  });

  it('is not a booking when the request says nothing about booking: no day is needed', async () => {
    const response = await call('/requests', { method: 'POST', tenant: 'book-e', body: { vehicleId: 'v1', title: 'Just a request' } });
    expect(((await response.json()) as { request: { status: string } }).request.status).toBe('requested');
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

describe('the contract in contracts/upkeep.openapi.json', () => {
  const contract = JSON.parse(readFileSync('contracts/upkeep.openapi.json', 'utf8')) as OpenApi;

  it('lists exactly the routes the service has', async () => {
    const { app } = await import('./server.js');
    expect(compareRoutes(app, contract)).toEqual([]);
  });

  it('describes every answer the service gives, field by field', async () => {
    const key = `contract-${Date.now()}`;
    const first = { method: 'POST', tenant: 'contract-test', key, body: { vehicleId: 'v1', title: 'Contract check' } };
    const cases: [string, string, string, number, Record<string, unknown>?][] = [
      ['GET', '/health', '/health', 200],
      ['POST', '/requests', '/requests', 201, first],
      ['POST', '/requests', '/requests', 409, { ...first, body: { vehicleId: 'v1', title: 'Another thing' } }],
      ['POST', '/requests', '/requests', 422, { method: 'POST', tenant: 'contract-test', body: { vehicleId: '', title: 'x' } }],
      ['POST', '/requests', '/requests', 201, { method: 'POST', tenant: 'contract-test', body: { vehicleId: 'v1', title: 'A booking', booking: true, preferredDay: weekday(9) } }],
      ['GET', '/requests?first=5', '/requests', 200, { tenant: 'contract-test' }],
      ['GET', '/requests/stats', '/requests/stats', 200, { tenant: 'contract-test' }],
      ['GET', '/recalls?make=FORD&model=F-150&year=2013&first=3', '/recalls', 200],
    ];
    const wrong: string[] = [];
    for (const [method, url, template, status, init] of cases) {
      const response = await call(url, { method, ...init } as never);
      expect(response.status, `${method} ${url}`).toBe(status);
      wrong.push(...checkAnswer(contract, method, template, status, await response.json()));
    }
    expect(wrong).toEqual([]);
  });
});

