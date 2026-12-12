// Run: node examples/itel.ts
import { recommend } from '../src/engine/index.ts';
import { itelInput } from '../test/fixtures.ts';

const rec = recommend(itelInput());
console.log(JSON.stringify(rec, null, 2));
