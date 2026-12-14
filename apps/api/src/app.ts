// Builds the Fastify app. index.ts starts it; tests build it with a fake or real database
// and call app.inject(), so nothing here opens a port or reads process.env.

import Fastify, { LogController, type FastifyInstance } from 'fastify';
import swagger from '@fastify/swagger';
import cookie from '@fastify/cookie';
import { registerAuth, type AuthOptions } from './auth/routes.ts';
import { loggerOptions, requestIdFrom, type LogStream } from './logging.ts';
import { errorHandler, problemSchema, sendProblem, plainProblem } from './problems.ts';
import { assertValidPolicy, checkAccess, type AuthPolicy } from './access/policy.ts';
import { registerBusinessRoutes } from './access/businesses.ts';
import { assertIdempotentRoute, registerIdempotency, type IdempotencyOptions } from './idempotency.ts';

export type { AuthPolicy } from './access/policy.ts';

declare module 'fastify' {
  interface FastifyContextConfig {
    auth?: AuthPolicy;
  }
  interface FastifyRequest {
    /** Set by the authentication hook (auth/routes.ts); null for anonymous requests. */
    userId: string | null;
  }
}

/** All the API needs from the database to check readiness; a pg.Pool fits. */
export interface Db {
  query(sql: string): Promise<unknown>;
}

export interface AppOptions {
  db: Db;
  logLevel?: string;
  logStream?: LogStream;
  /** /readyz reports 503 if the database hasn't answered within this time. */
  readyTimeoutMs?: number;
  /** Login. Without it, no /auth routes exist and every caller is anonymous. */
  auth?: AuthOptions;
  /** Tuning for routes with config.idempotent (idempotency.ts). */
  idempotency?: IdempotencyOptions;
}

export async function buildApp(opts: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: loggerOptions({ level: opts.logLevel, stream: opts.logStream }),
    genReqId: requestIdFrom,
    logController: new LogController({
      requestIdLogLabel: 'requestId',
      // We log one line per request ourselves (below), with the route pattern instead of the
      // raw URL, so query strings holding personal data never reach the logs.
      disableRequestLogging: true,
    }),
  });

  app.decorateRequest('userId', null);
  app.decorateRequest('sessionId', null);
  app.decorateRequest('userRole', null);
  app.decorateRequest('actor', null);
  app.decorateRequest('resource', null);

  // AGENTS.md: a route without an authorization policy (or with one we don't understand) fails at startup.
  app.addHook('onRoute', (route) => {
    const where = `${route.method} ${route.url}`;
    assertValidPolicy(route.config?.auth, where);
    if (typeof route.config.auth === 'object' && !opts.auth) {
      throw new Error(`Route ${where} checks ownership, which needs the database (auth options).`);
    }
    assertIdempotentRoute(route, Boolean(opts.auth));
  });

  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });

  app.addHook('onResponse', async (request, reply) => {
    request.log.info(
      {
        method: request.method,
        route: request.routeOptions.url ?? 'unmatched',
        statusCode: reply.statusCode,
        latencyMs: Math.round(reply.elapsedTime * 10) / 10,
        userId: request.userId,
      },
      'request completed',
    );
  });

  // Runs after the authentication hook (auth/routes.ts) has had its chance to set userId.
  // Resource policies then load the caller's memberships and the target row (access/policy.ts).
  app.addHook('preHandler', async (request, reply) => {
    const policy = request.routeOptions.config.auth;
    if (policy === 'public' || request.is404) return; // unmatched URLs go to the 404 handler
    if (policy === 'authenticated') {
      if (!request.userId) return sendProblem(request, reply, plainProblem(401, 'Sign in first.'));
      return;
    }
    // Deny by default: an unrecognised policy can't get here (onRoute), but if it did, refuse.
    if (typeof policy !== 'object' || !opts.auth) return sendProblem(request, reply, plainProblem(403));
    return checkAccess(request, reply, policy, opts.auth.pool);
  });

  // After the access check, so a caller who may not act never claims a key (idempotency.ts).
  registerIdempotency(app, opts.auth?.pool, opts.idempotency);

  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler((request, reply) => sendProblem(request, reply, plainProblem(404)));

  await app.register(swagger, {
    openapi: { info: { title: 'Reco API', version: '0.1.0' } },
  });

  await app.register(cookie);
  if (opts.auth) {
    await registerAuth(app, opts.auth);
    registerBusinessRoutes(app);
  }

  app.get('/openapi.json', { config: { auth: 'public' }, schema: { hide: true } }, async () => app.swagger());

  app.get(
    '/healthz',
    {
      config: { auth: 'public' },
      schema: {
        summary: 'Liveness: the process is up. Does not touch the database.',
        response: { 200: { type: 'object', properties: { status: { type: 'string', const: 'ok' } } } },
      },
    },
    async () => ({ status: 'ok' as const }),
  );

  const readyTimeoutMs = opts.readyTimeoutMs ?? 2_000;
  app.get(
    '/readyz',
    {
      config: { auth: 'public' },
      schema: {
        summary: 'Readiness: the database answers. 503 means do not send traffic yet.',
        response: {
          200: { type: 'object', properties: { status: { type: 'string', const: 'ready' } } },
          503: problemSchema,
        },
      },
    },
    async (request, reply) => {
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          opts.db.query('select 1'),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(`database did not answer within ${readyTimeoutMs}ms`)), readyTimeoutMs);
          }),
        ]);
        return { status: 'ready' as const };
      } catch (err) {
        request.log.warn({ err }, 'readiness check failed');
        return sendProblem(request, reply, plainProblem(503, 'The database is not reachable.'));
      } finally {
        clearTimeout(timer);
      }
    },
  );

  return app;
}
