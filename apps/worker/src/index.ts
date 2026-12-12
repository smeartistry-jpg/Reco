// Placeholder for the Reco background worker (pg-boss and the outbox arrive in RECO-M0-08).
// For now it only proves the workspace resolves @reco/domain.
import { ENGINE_VERSION } from '@reco/domain/engine';

console.log(JSON.stringify({ service: 'worker', msg: 'placeholder', engineVersion: ENGINE_VERSION }));
