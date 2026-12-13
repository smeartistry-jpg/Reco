// Builds the Fastify app. index.ts starts it; tests build it with a fake or real database
// and call app.inject(), so nothing here opens a port or reads process.env.

import Fastify, { LogController, type FastifyInstance } from 'fastify';
import swagger from '@fastify/swagger';
import { loggerOptions, requestIdFrom, type LogStream } from './logging.ts';
import { errorHandler, problemSchema, sendProblem, plainProblem } from './problems.ts';

/** Who may call a route. Only 'public' exists until login lands (RECO-M0-05). */
export type AuthPolicy = 'public';

declare module 'fastify' {
  interface FastifyContextConfig {
    auth?: AuthPolicy;
  }
  interface FastifyRequest {
    /** Set by authentication (RECO-M0-05); null for anonymous requests. */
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

  // AGENTS.md: a route without an authorization policy fails at startup.
  app.addHook('onRoute', (route) => {
    if (!route.config?.auth) {
      throw new Error(`Route ${route.method} ${route.url} has no authorization policy (config.auth).`);
    }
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

  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler((request, reply) => sendProblem(request, reply, plainProblem(404)));

  await app.register(swagger, {
    openapi: { info: { title: 'Reco API', version: '0.1.0' } },
  });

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
