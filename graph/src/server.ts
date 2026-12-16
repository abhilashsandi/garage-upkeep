import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'graphql';
import { callBackend, has, requirePermission, startSubgraph, type BaseContext } from '@garage/subgraph-kit';

const service = process.env.UPKEEP_SERVICE_URL ?? 'http://upkeep-service:5610';
const secret = process.env.INTERNAL_SECRET ?? 'local-internal-secret';
const typeDefs = parse(readFileSync(join(process.cwd(), 'graph', 'schema.graphql'), 'utf8'));

interface Ctx extends BaseContext {
  call<T>(path: string, init?: { method?: string; body?: unknown; key?: string }): Promise<T>;
}
const extend = (base: BaseContext): Omit<Ctx, keyof BaseContext> => ({
  async call<T>(path: string, init: { method?: string; body?: unknown; key?: string } = {}) {
    const answer = await callBackend<T>(`${service}${path}`, { ...init, tenant: base.principal.tenant, trace: base.traceparent, headers: { 'x-garage-internal': secret, 'x-garage-sub': base.principal.sub, ...(init.key && { 'idempotency-key': init.key }) } });
    if (!answer.ok) {
      if (answer.status === 422 && answer.problems) return { problems: answer.problems } as T;
      throw new Error(answer.message);
    }
    return answer.data;
  },
});
const qs = (o: Record<string, unknown>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

/** Whoever manages upkeep sees every request of the business. Anyone else sees the requests they made. */
const ownOnly = (ctx: Ctx) => !has(ctx, 'upkeep:manage');

await startSubgraph<Ctx>({
  name: 'upkeep-graph',
  // The token the gateway makes for this subgraph; the name it is registered under.
  audience: 'garage:upkeep',
  port: Number(process.env.PORT ?? 5600),
  typeDefs,
  extend,
  ready: async () => (await fetch(`${service}/health`)).ok,
  resolvers: {
    Query: {
      serviceRequests: (_: unknown, a: { status?: string; first: number; after?: string }, ctx: Ctx) => {
        requirePermission(ctx, 'upkeep:read');
        return ctx.call(`/requests${qs({ status: a.status, first: Math.min(a.first, 50), after: a.after, requestedBy: ownOnly(ctx) ? ctx.principal.sub : undefined })}`);
      },
      requestStats: async (_: unknown, __: unknown, ctx: Ctx) => {
        requirePermission(ctx, 'upkeep:read');
        // Counts across the whole business are for whoever manages upkeep; anyone else gets an empty list, not an error.
        if (ownOnly(ctx)) return [];
        return (await ctx.call<{ rows: unknown[] }>('/requests/stats')).rows;
      },
      recallsFor: async (_: unknown, a: { make?: string; model?: string; year?: number; first?: number }, ctx: Ctx) => {
        requirePermission(ctx, 'upkeep:read');
        const out = await ctx.call<{ rows: { id: string }[]; recorded: boolean }>(`/recalls${qs({ make: a.make, model: a.model, year: a.year, first: a.first ?? 10 })}`);
        return out.rows.map((r) => ({ ...r, recorded: out.recorded }));
      },
    },
    Mutation: {
      requestService: async (_: unknown, a: { input: { vehicleId: string; title: string; notes?: string; preferredDay?: string } }, ctx: Ctx) => {
        requirePermission(ctx, 'upkeep:request');
        const out = await ctx.call<{ request?: unknown; problems?: { field: string; message: string }[] }>('/requests', { method: 'POST', body: a.input, key: ctx.idempotencyKey });
        return { request: out.request ?? null, problems: out.problems ?? [] };
      },
    },
    Vehicle: {
      __resolveReference: (ref: { id: string }) => ref,
      recalls: async (v: { make: string; model: string; year: number }, a: { first: number }, ctx: Ctx) => {
        requirePermission(ctx, 'upkeep:read');
        const out = await ctx.call<{ rows: { id: string }[]; recorded: boolean }>(`/recalls${qs({ make: v.make, model: v.model, year: v.year, first: Math.min(a.first, 50) })}`);
        return out.rows.map((r) => ({ ...r, recorded: out.recorded }));
      },
      serviceRequests: async (v: { id: string }, a: { first: number }, ctx: Ctx) => {
        requirePermission(ctx, 'upkeep:read');
        return (await ctx.call<{ rows: unknown[] }>(`/requests${qs({ vehicleId: v.id, first: Math.min(a.first, 50) })}`)).rows;
      },
    },
  },
});
