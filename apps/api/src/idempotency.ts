// Idempotency-Key support (RECO-M0-07). A route opts in with `config: { idempotent: true }`.
//
//   1. preHandler (after the access check): the header is required (400 without it). We open a
//      transaction and claim (caller, key) in idempotency_keys. If another request with the same
//      key is still running, Postgres makes us wait on its row until it commits or rolls back.
//   2. The handler does its side effects on request.idempotency.client, inside that transaction.
//   3. onSend: a 2xx response is stored on the row and everything commits together. Anything
//      else rolls back, so a failed attempt leaves no trace and the client can retry with the key.
//
// A later request with the same key gets the stored response (same status, headers and bytes);
// with a different body or route it gets 422; if it waited longer than waitMs it gets 409.
import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { IDEMPOTENCY_KEY_TTL_MS, canonicalJson, decideIdempotentRequest, isValidIdempotencyKey } from '@reco/domain';
import { sendProblem, type Problem } from './problems.ts';

export interface IdempotencyOptions {
  /** How long a duplicate waits for the first request with its key before getting 409. */
  waitMs?: number;
}

interface Claim {
  client: pg.PoolClient;
  actor: string;
  key: string;
  finished: boolean;
}

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Require an Idempotency-Key and run the handler at most once per (caller, key). */
    idempotent?: boolean;
  }
  interface FastifyRequest {
    /** On idempotent routes: the transaction the handler must use for its side effects. */
    idempotency: { client: pg.PoolClient; key: string } | null;
  }
}

const HEADER = 'idempotency-key';
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const claims = new WeakMap<FastifyRequest, Claim>();

const problem = (status: number, slug: string, title: string, detail: string): Problem => ({ type: `urn:reco:problem:${slug}`, title, status, detail });

export function requestHash(request: FastifyRequest): string {
  const subject = { method: request.method, route: request.routeOptions.url, params: request.params ?? {}, body: request.body ?? null };
  return createHash('sha256').update(canonicalJson(subject)).digest('hex');
}

/** Startup check: only authenticated mutating routes with a database can be idempotent. */
export function assertIdempotentRoute(route: { method: string | string[]; url: string; config?: { idempotent?: boolean; auth?: unknown } }, hasPool: boolean) {
  if (!route.config?.idempotent) return;
  const where = `${String(route.method)} ${route.url}`;
  const methods = Array.isArray(route.method) ? route.method : [route.method];
  if (!methods.every((m) => MUTATING.has(m))) throw new Error(`Route ${where} is idempotent but not a POST, PUT, PATCH or DELETE.`);
  if (route.config.auth === 'public') throw new Error(`Route ${where} is idempotent, which needs a signed-in caller to scope keys.`);
  if (!hasPool) throw new Error(`Route ${where} is idempotent, which needs the database (auth options).`);
}

async function finish(request: FastifyRequest, commit: boolean) {
  const claim = claims.get(request);
  if (!claim || claim.finished) return;
  claim.finished = true;
  try {
    await claim.client.query(commit ? 'COMMIT' : 'ROLLBACK');
  } finally {
    claim.client.release();
  }
}

export function registerIdempotency(app: FastifyInstance, pool: pg.Pool | undefined, opts: IdempotencyOptions = {}) {
  const waitMs = opts.waitMs ?? 3_000;
  app.decorateRequest('idempotency', null);

  app.addHook('preHandler', async (request, reply) => {
    if (!request.routeOptions.config.idempotent || request.is404 || !pool) return;
    const key = request.headers[HEADER];
    if (!isValidIdempotencyKey(key)) {
      return sendProblem(request, reply, problem(400, 'idempotency-key-required', 'Idempotency-Key required',
        'Send an Idempotency-Key header (1 to 255 visible characters, e.g. a UUID), and reuse it when you retry this action.'));
    }
    const actor = `user:${request.userId}`;
    const route = `${request.method} ${request.routeOptions.url}`;
    const hash = requestHash(request);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('lock_timeout', $1, true)`, [`${waitMs}ms`]);
      // Claims a new key, or an expired one. Blocks while another transaction holds this key.
      const claimed = await client.query(
        `INSERT INTO idempotency_keys (actor, key, route, request_hash, status, created_at, expires_at)
         VALUES ($1, $2, $3, $4, 'in_progress', now(), now() + $5 * interval '1 millisecond')
         ON CONFLICT (actor, key) DO UPDATE SET route = EXCLUDED.route, request_hash = EXCLUDED.request_hash,
           status = 'in_progress', response_status = NULL, response_content_type = NULL, response_body = NULL,
           created_at = EXCLUDED.created_at, expires_at = EXCLUDED.expires_at
         WHERE idempotency_keys.expires_at <= now()
         RETURNING 1`,
        [actor, key, route, hash, IDEMPOTENCY_KEY_TTL_MS],
      );
      if (claimed.rowCount === 1) {
        claims.set(request, { client, actor, key, finished: false });
        request.idempotency = { client, key };
        return;
      }
      const { rows } = await client.query<{ request_hash: string; response_status: number; response_content_type: string | null; response_body: string }>(
        'SELECT request_hash, response_status, response_content_type, response_body FROM idempotency_keys WHERE actor = $1 AND key = $2',
        [actor, key],
      );
      await client.query('ROLLBACK');
      client.release();
      const stored = rows[0]!;
      if (decideIdempotentRequest({ requestHash: stored.request_hash }, hash) === 'mismatch') {
        request.log.info({ route }, 'idempotency key reused with a different request');
        return sendProblem(request, reply, problem(422, 'idempotency-key-reused', 'Idempotency-Key already used',
          'This Idempotency-Key was already used for a different request. Use a new key for a new action.'));
      }
      request.log.info({ route, statusCode: stored.response_status }, 'idempotent replay');
      reply.code(stored.response_status).header('idempotent-replayed', 'true');
      if (stored.response_content_type) reply.header('content-type', stored.response_content_type);
      return reply.send(stored.response_body);
    } catch (err) {
      if (!claims.has(request)) {
        await client.query('ROLLBACK').catch(() => undefined);
        client.release();
      }
      if ((err as { code?: string }).code === '55P03') {
        return sendProblem(request, reply, problem(409, 'idempotency-key-in-progress', 'Request in progress',
          'A request with this Idempotency-Key is still being processed. Retry shortly with the same key.'));
      }
      throw err;
    }
  });

  // Store a successful response with the side effects, or undo everything.
  app.addHook('onSend', async (request, reply: FastifyReply, payload) => {
    const claim = claims.get(request);
    if (!claim || claim.finished) return payload;
    const ok = reply.statusCode >= 200 && reply.statusCode < 300;
    const body = typeof payload === 'string' ? payload : Buffer.isBuffer(payload) ? payload.toString('utf8') : null;
    if (!ok || body === null) {
      if (ok) request.log.error('idempotent route sent a streamed body, which cannot be stored; rolled back');
      await finish(request, false);
      return payload;
    }
    try {
      await claim.client.query(
        `UPDATE idempotency_keys SET status = 'completed', response_status = $3, response_content_type = $4, response_body = $5
         WHERE actor = $1 AND key = $2`,
        [claim.actor, claim.key, reply.statusCode, String(reply.getHeader('content-type') ?? '') || null, body],
      );
      await finish(request, true);
    } catch (err) {
      await finish(request, false).catch(() => undefined);
      throw err;
    }
    return payload;
  });

  // Safety net: a request that never reached onSend (client went away, timeout) must not hold
  // its transaction or connection.
  const abandon = async (request: FastifyRequest) => finish(request, false);
  app.addHook('onResponse', abandon);
  app.addHook('onRequestAbort', abandon);
  app.addHook('onTimeout', abandon);
}
