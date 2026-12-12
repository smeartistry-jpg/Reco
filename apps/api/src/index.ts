// Placeholder for the Reco HTTP API (Fastify arrives in RECO-M0-04).
// For now it only proves the workspace resolves @reco/domain.
import { jobMachine } from '@reco/domain';

console.log(JSON.stringify({ service: 'api', msg: 'placeholder', jobMachine: jobMachine.def.name }));
