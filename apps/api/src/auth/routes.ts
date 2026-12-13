// Login endpoints and the hook that works out who is calling (RECO-M0-05).
//   Business dashboard (web): verify sets an HttpOnly cookie; the browser sends it back.
//   Technician app: verify returns a 15-minute access token (sent as "Authorization: Bearer")
//   and a single-use refresh token that the app keeps in the phone's secure storage.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { normalizeEmail, normalizePhone, type LoginIdentity } from '@reco/domain';
import { problemSchema, sendProblem, plainProblem } from '../problems.ts';
import type { OtpSender } from './sender.ts';
import { authenticate, logout, refreshTokens, requestCode, verifyCode, type AuthContext, type IssuedTokens } from './store.ts';

export const SESSION_COOKIE = 'reco_session';

export interface AuthOptions extends Omit<AuthContext, 'now'> {
  sender: OtpSender;
  now?: () => Date;
}

declare module 'fastify' {
  interface FastifyRequest {
    sessionId: string | null;
    userRole: string | null;
  }
}

const identityProps = {
  email: { type: 'string', maxLength: 254, description: 'Business users and ops.' },
  phone: { type: 'string', maxLength: 32, description: 'Technicians. Nigerian local format or E.164.' },
} as const;

const userSchema = { type: 'object', properties: { id: { type: 'string' }, role: { type: 'string' } } } as const;
const appTokensSchema = {
  type: 'object',
  properties: {
    user: userSchema,
    accessToken: { type: 'string' },
    accessTokenExpiresAt: { type: 'string', format: 'date-time' },
    refreshToken: { type: 'string' },
    refreshTokenExpiresAt: { type: 'string', format: 'date-time' },
  },
} as const;

/** Same body whether or not the account exists, so the endpoint can't be used to find accounts. */
export const REQUEST_ACCEPTED = { message: 'If an account matches, a code is on its way. It expires in 10 minutes.' };

const invalidCode = {
  type: 'urn:reco:problem:invalid-code',
  title: 'Invalid code',
  status: 401,
  detail: 'That code is wrong, expired or already used. Check it, or request a new one.',
};

function identityFrom(body: { email?: string; phone?: string }): LoginIdentity | null {
  if ((body.email === undefined) === (body.phone === undefined)) return null;
  const address = body.email !== undefined ? normalizeEmail(body.email) : normalizePhone(body.phone!);
  if (!address) return null;
  return body.email !== undefined ? { channel: 'email', address } : { channel: 'sms', address };
}

const badIdentity = (request: FastifyRequest, reply: FastifyReply) =>
  sendProblem(request, reply, { ...plainProblem(400, 'Send exactly one of email or phone, in a valid format.'), type: 'urn:reco:problem:invalid-request', title: 'Invalid request' });

const appBody = (t: IssuedTokens) => ({ user: t.user, ...t.app! });

function bearer(request: FastifyRequest): string | null {
  const h = request.headers.authorization;
  return h?.startsWith('Bearer ') ? h.slice(7).trim() || null : null;
}

export async function registerAuth(app: FastifyInstance, opts: AuthOptions): Promise<void> {
  const ctx: AuthContext = { pool: opts.pool, secret: opts.secret, now: opts.now ?? (() => new Date()) };

  // Works out who is calling, for every route. Routes marked auth: 'authenticated' then refuse
  // anonymous callers (app.ts). A bad or expired token simply means anonymous.
  app.addHook('onRequest', async (request) => {
    const token = bearer(request);
    const cookie = request.cookies[SESSION_COOKIE];
    const who = token ? await authenticate(ctx, token, 'access') : cookie ? await authenticate(ctx, cookie, 'web') : null;
    if (who) {
      request.userId = who.userId;
      request.sessionId = who.sessionId;
      request.userRole = who.role;
    }
  });

  app.post(
    '/auth/otp/request',
    {
      config: { auth: 'public' },
      schema: {
        summary: 'Send a one-time code by email (business) or SMS (technician). Same answer whether or not the account exists.',
        body: { type: 'object', properties: identityProps },
        response: { 202: { type: 'object', properties: { message: { type: 'string' } } }, 400: problemSchema },
      },
    },
    async (request, reply) => {
      const who = identityFrom(request.body as { email?: string; phone?: string });
      if (!who) return badIdentity(request, reply);
      const issued = await requestCode(ctx, who);
      if (issued) {
        request.log.info({ challengeId: issued.challengeId, userId: issued.userId }, 'otp issued');
        // Not awaited: the answer must not wait for (or reveal) the email or SMS provider.
        opts.sender.send(who, issued.code).catch((err) => request.log.error({ err, challengeId: issued.challengeId }, 'otp send failed'));
      }
      return reply.code(202).send(REQUEST_ACCEPTED);
    },
  );

  app.post(
    '/auth/otp/verify',
    {
      config: { auth: 'public' },
      schema: {
        summary: 'Exchange a code for a session: a cookie for the web dashboard, tokens for the app.',
        body: {
          type: 'object',
          required: ['code', 'client'],
          properties: { ...identityProps, code: { type: 'string', pattern: '^[0-9]{6}$' }, client: { type: 'string', enum: ['web', 'app'] } },
        },
        // Web gets only `user` (the token is in the cookie); the app also gets its tokens.
        response: { 200: appTokensSchema, 400: problemSchema, 401: problemSchema },
      },
    },
    async (request, reply) => {
      const body = request.body as { email?: string; phone?: string; code: string; client: 'web' | 'app' };
      const who = identityFrom(body);
      if (!who) return badIdentity(request, reply);
      const result = await verifyCode(ctx, who, body.code, body.client);
      if (!result.ok) {
        request.log.info({ outcome: result.outcome, userId: result.userId, challengeId: result.challengeId }, 'otp rejected');
        return sendProblem(request, reply, invalidCode);
      }
      const t = result.tokens;
      request.userId = t.user.id;
      request.log.info({ challengeId: result.challengeId, sessionId: t.sessionId, userId: t.user.id, client: body.client }, 'signed in');
      if (!t.web) return appBody(t);
      reply.setCookie(SESSION_COOKIE, t.web.token, { httpOnly: true, secure: true, sameSite: 'lax', path: '/', expires: t.web.expiresAt });
      return { user: t.user };
    },
  );

  app.post(
    '/auth/token/refresh',
    {
      config: { auth: 'public' },
      schema: {
        summary: 'Technician app: swap a refresh token for a new pair. Each refresh token works once; reusing one signs the session out.',
        body: { type: 'object', required: ['refreshToken'], properties: { refreshToken: { type: 'string', maxLength: 128 } } },
        response: { 200: appTokensSchema, 401: problemSchema },
      },
    },
    async (request, reply) => {
      const result = await refreshTokens(ctx, (request.body as { refreshToken: string }).refreshToken);
      if (!result.ok) {
        const log = result.reason === 'reuse_detected' ? request.log.warn.bind(request.log) : request.log.info.bind(request.log);
        log({ reason: result.reason, sessionId: result.sessionId }, 'refresh rejected');
        return sendProblem(request, reply, { type: 'urn:reco:problem:invalid-token', title: 'Invalid token', status: 401, detail: 'Sign in again.' });
      }
      request.userId = result.tokens.user.id;
      return appBody(result.tokens);
    },
  );

  app.post(
    '/auth/logout',
    { config: { auth: 'authenticated' }, schema: { summary: 'End the current session (cookie or bearer token).', response: { 204: { type: 'null' } } } },
    async (request, reply) => {
      await logout(ctx, request.sessionId!);
      request.log.info({ sessionId: request.sessionId }, 'signed out');
      reply.clearCookie(SESSION_COOKIE, { path: '/' });
      return reply.code(204).send();
    },
  );

  app.get(
    '/auth/me',
    { config: { auth: 'authenticated' }, schema: { summary: 'Who is signed in.', response: { 200: { type: 'object', properties: { user: userSchema } } } } },
    async (request) => ({ user: { id: request.userId!, role: request.userRole! } }),
  );
}
