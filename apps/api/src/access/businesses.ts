// Business endpoints. RECO-M0-06 adds only the read, to put ownership checks on a real row;
// creating businesses and inviting members arrive with RECO-M1-02.
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { problemSchema } from '../problems.ts';
import type { ResourcePolicy } from './policy.ts';

type BusinessRow = { type: 'business'; businessId: string; name: string };

const readBusiness: ResourcePolicy<BusinessRow> = {
  action: 'business.read',
  async resource(request, pool: pg.Pool) {
    const { businessId } = request.params as { businessId: string };
    const { rows } = await pool.query<{ id: string; name: string }>('SELECT id, name FROM businesses WHERE id = $1', [businessId]);
    return rows[0] ? { type: 'business', businessId: rows[0].id, name: rows[0].name } : null;
  },
};

export function registerBusinessRoutes(app: FastifyInstance) {
  app.get(
    '/businesses/:businessId',
    {
      config: { auth: readBusiness },
      schema: {
        summary: 'A business you belong to, and your role in it. Any other business answers 404.',
        params: { type: 'object', required: ['businessId'], properties: { businessId: { type: 'string', format: 'uuid' } } },
        response: {
          200: {
            type: 'object',
            properties: {
              business: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' } } },
              yourRole: { type: ['string', 'null'], enum: ['owner', 'member', null] },
            },
          },
          401: problemSchema,
          404: problemSchema,
        },
      },
    },
    async (request) => {
      const row = request.resource as BusinessRow;
      const actor = request.actor!;
      const membership = actor.kind === 'user' ? actor.memberships.find((m) => m.businessId === row.businessId) : undefined;
      request.log.info({ businessId: row.businessId }, 'business read');
      return { business: { id: row.businessId, name: row.name }, yourRole: membership?.role ?? null };
    },
  );
}
