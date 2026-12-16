import { tracingMiddleware } from '@garage/subgraph-kit';
import express from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { addRequest, bookedOn, claimKey, finishKey, listRequests, migrate, releaseKey, statsFor, type ServiceRequest } from './db.js';

const port = Number(process.env.PORT ?? 5610);
const secret = process.env.INTERNAL_SECRET ?? 'local-internal-secret';
const recorded = JSON.parse(readFileSync(join(process.cwd(), 'service', 'fixtures', 'recalls.json'), 'utf8')) as Record<string, Recall[]>;

interface Recall { id: string; title: string; component: string; reportedOn: string; summary: string }
const MAX_PER_DAY = 3;
const DAYS_AHEAD = 60;
/** What is wrong with a booking day, in words for the person, or nothing. Weekdays only, tomorrow to 60 days away, three a day. */
export async function dayProblem(tenantId: string, day: string, today = new Date()): Promise<string | undefined> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return 'Pick the day you want.';
  const date = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== day) return 'That is not a real date.';
  const start = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const away = Math.round((date.getTime() - start) / 86_400_000);
  if (away < 1) return 'Pick a day from tomorrow on.';
  if (away > DAYS_AHEAD) return `We book up to ${DAYS_AHEAD} days ahead.`;
  if ([0, 6].includes(date.getUTCDay())) return 'We book Monday to Friday.';
  if ((await bookedOn(tenantId, day)) >= MAX_PER_DAY) return 'That day is full. Pick another.';
  return undefined;
}

const cache = new Map<string, { at: number; rows: Recall[]; recorded: boolean }>();
const DAY = 86_400_000;

/** Recalls from NHTSA's free service, kept for a day. If it cannot be reached, a recorded real answer is used and flagged. */
async function recallsFor(make: string, model: string, year: number): Promise<{ rows: Recall[]; recorded: boolean }> {
  const key = `${make}|${model}|${year}`.toLowerCase();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < DAY) return hit;
  let found: { rows: Recall[]; recorded: boolean } | undefined;
  if (process.env.NHTSA_OFFLINE !== '1' && process.env.NHTSA_DOWN !== '1') {
    try {
      const response = await fetch(`https://api.nhtsa.gov/recalls/recallsByVehicle?make=${encodeURIComponent(make)}&model=${encodeURIComponent(model)}&modelYear=${year}`, { signal: AbortSignal.timeout(3500) });
      if (response.ok) {
        const body = (await response.json()) as { results?: { NHTSACampaignNumber: string; Component: string; ReportReceivedDate: string; Summary: string }[] };
        found = {
          recorded: false,
          rows: (body.results ?? []).slice(0, 12).map((r) => {
            const [d, m, y] = r.ReportReceivedDate.split('/');
            return { id: r.NHTSACampaignNumber, component: r.Component, title: r.Component.split(':').map((s) => s.toLowerCase()).join(' › ').replace(/^./, (c) => c.toUpperCase()), reportedOn: `${y}-${m}-${d}`, summary: (r.Summary ?? '').slice(0, 300) };
          }),
        };
      }
    } catch { /* use the recorded answer */ }
  }
  if (process.env.NHTSA_DOWN === '1') throw new Error('The recall source is down.');
  found ??= { rows: recorded[key] ?? [], recorded: true };
  cache.set(key, { at: Date.now(), ...found });
  // The cache is bounded: the oldest answers go first.
  if (cache.size > 500) cache.delete(cache.keys().next().value as string);
  return found;
}

export const app = express();
app.disable('x-powered-by');
app.use(tracingMiddleware('upkeep-service', { log: true }));
app.use(express.json({ limit: '100kb' }));
app.get('/health', (_req, res) => void res.json({ ok: true, service: 'upkeep-service' }));
app.use((req, res, next) => {
  if (req.header('x-garage-internal') !== secret || !req.header('x-garage-tenant')) return void res.status(401).json({ message: 'Not allowed.' });
  next();
});
const tenant = (req: express.Request) => req.header('x-garage-tenant')!;
/** Passes a failed query on to the error handler instead of leaving the request hanging. */
const wrap = (fn: (req: express.Request, res: express.Response) => Promise<unknown>): express.RequestHandler => (req, res, next) => void fn(req, res).catch(next);

app.get('/recalls', async (req, res) => {
  const { make = '', model = '', year = '0', first = '10' } = req.query as Record<string, string>;
  if (!make || !model || !Number(year)) return void res.json({ rows: [], recorded: false });
  try {
    const out = await recallsFor(make, model, Number(year));
    res.json({ rows: out.rows.slice(0, Math.min(Number(first), 50)), recorded: out.recorded });
  } catch (error) {
    res.status(503).json({ message: error instanceof Error ? error.message : 'Unavailable' });
  }
});
app.get('/requests', wrap(async (req, res) => {
  const { status = '', vehicleId = '', requestedBy = '', first = '20', after = '0' } = req.query as Record<string, string>;
  res.json(await listRequests(tenant(req), { status, vehicleId, requestedBy, first: Math.max(1, Math.min(Number(first) || 20, 50)), after: Math.max(0, Number(after) || 0) }));
}));
app.get('/requests/stats', wrap(async (req, res) => res.json({ rows: await statsFor(tenant(req)) })));
app.post('/requests', wrap(async (req, res) => {
  const key = req.header('idempotency-key');
  const hash = createHash('sha256').update(JSON.stringify(req.body ?? {})).digest('hex');
  if (key) {
    const claim = await claimKey(tenant(req), key, hash);
    if (claim === 'different') return void res.status(409).json({ message: 'That key was used with different values.' });
    if (claim === 'busy') return void res.status(409).json({ message: 'The first press is still being handled.' });
    if (claim !== 'claimed') return void res.status(claim.status).json(claim.body);
  }
  const { vehicleId = '', title = '', notes = '', preferredDay = '', booking = false } = req.body as { vehicleId?: string; title?: string; notes?: string; preferredDay?: string; booking?: boolean };
  const problems: { field: string; message: string }[] = [];
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(vehicleId))) problems.push({ field: 'vehicleId', message: 'Choose the vehicle this is for.' });
  if (String(title).trim().length < 2) problems.push({ field: 'title', message: 'Say what needs doing, in a few words.' });
  if (String(notes).length > 500) problems.push({ field: 'notes', message: 'Keep the notes under 500 characters.' });
  const day = String(preferredDay ?? '').trim();
  if (booking === true) {
    const why = await dayProblem(tenant(req), day);
    if (why) problems.push({ field: 'preferredDay', message: why });
  } else if (day && !/^\d{4}-\d{2}-\d{2}$/.test(day)) problems.push({ field: 'preferredDay', message: 'Use a date such as 2026-12-21.' });
  let out: { status: number; body: unknown };
  if (problems.length > 0) out = { status: 422, body: { problems } };
  else {
    const request: ServiceRequest = { id: `r${randomUUID().slice(0, 6)}`, tenant: tenant(req), vehicleId: String(vehicleId), title: String(title).trim(), notes: String(notes), status: booking === true ? 'scheduled' : 'requested', ...(day && { preferredDay: day }), ...(booking === true && { scheduledFor: day }), requestedOn: new Date().toISOString().slice(0, 10), requestedBy: req.header('x-garage-sub') ?? '', estimatedDays: 2 };
    try {
      await addRequest(request);
    } catch (error) {
      if (key) await releaseKey(tenant(req), key);
      throw error;
    }
    out = { status: 201, body: { request } };
  }
  // Only what worked is remembered. A refusal changed nothing, so the form may be sent again, corrected, with the same key.
  if (key) await (out.status < 400 ? finishKey(tenant(req), key, hash, out.status, out.body) : releaseKey(tenant(req), key));
  res.status(out.status).json(out.body);
}));

// A failed query answers 500 with no details; the log has them.
app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error(JSON.stringify({ level: 'error', service: 'upkeep-service', message: error instanceof Error ? error.message : String(error) }));
  res.status(500).json({ message: 'Something went wrong.' });
});

if (process.env.NODE_ENV !== 'test') {
  await migrate();
  app.listen(port, '0.0.0.0', () => console.log(JSON.stringify({ level: 'info', service: 'upkeep-service', message: 'listening', port })));
}
