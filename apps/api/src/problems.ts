// Every error leaves the API as an RFC 7807 "problem details" body
// (Content-Type: application/problem+json). Domain errors get their own status codes
// (AGENTS.md: illegal transition 409, failed guard 422); anything unexpected becomes a
// generic 500 that never reveals the message or stack trace.

import { STATUS_CODES } from 'node:http';
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { describeDomainError } from '@reco/domain';

export interface Problem {
  type: string;
  title: string;
  status: number;
  detail?: string;
  requestId?: string;
  [extension: string]: unknown;
}

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';

/** JSON schema for route responses. Extra members (allowedEvents, failures, ...) pass through. */
export const problemSchema = {
  type: 'object',
  required: ['type', 'title', 'status'],
  properties: {
    type: { type: 'string' },
    title: { type: 'string' },
    status: { type: 'integer' },
    detail: { type: 'string' },
    requestId: { type: 'string' },
  },
  additionalProperties: true,
} as const;

export const plainProblem = (status: number, detail?: string): Problem => ({
  type: 'about:blank',
  title: STATUS_CODES[status] ?? 'Error',
  status,
  ...(detail ? { detail } : {}),
});

export function toProblem(err: FastifyError | Error): Problem {
  const domain = describeDomainError(err);
  if (domain?.kind === 'illegal_transition') {
    const { machine, from, event, allowedEvents } = domain;
    return { type: 'urn:reco:problem:illegal-transition', title: 'Illegal transition', status: 409, detail: err.message, machine, from, event, allowedEvents };
  }
  if (domain?.kind === 'guard_failed') {
    const { machine, from, event, failures } = domain;
    return { type: 'urn:reco:problem:guard-failed', title: 'Business rule failed', status: 422, detail: err.message, machine, from, event, failures };
  }
  if (domain?.kind === 'rule_failed') {
    return { type: 'urn:reco:problem:rule-failed', title: 'Business rule failed', status: 422, detail: err.message, rule: domain.rule };
  }

  const fe = err as FastifyError;
  if (fe.validation) {
    return { ...plainProblem(400, err.message), type: 'urn:reco:problem:invalid-request', title: 'Invalid request' };
  }
  // Fastify's own client errors (bad JSON, wrong content type, body too large) are safe to explain.
  if (typeof fe.statusCode === 'number' && fe.statusCode >= 400 && fe.statusCode < 500) {
    return plainProblem(fe.statusCode, err.message);
  }
  return plainProblem(500);
}

export function sendProblem(request: FastifyRequest, reply: FastifyReply, problem: Problem): FastifyReply {
  return reply
    .code(problem.status)
    .type(PROBLEM_CONTENT_TYPE)
    .send({ ...problem, requestId: request.id });
}

export function errorHandler(this: unknown, err: FastifyError, request: FastifyRequest, reply: FastifyReply) {
  const problem = toProblem(err);
  if (problem.status >= 500) request.log.error({ err }, 'unhandled error');
  else request.log.info({ problemType: problem.type, status: problem.status }, 'request rejected');
  return sendProblem(request, reply, problem);
}
