// drizzle-kit reads this to turn the TypeScript schema (src/schema) into SQL migration files
// (`pnpm --filter @reco/db generate`). It never connects to a database; `pnpm db:migrate` applies them.
import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema/index.ts',
  out: './migrations',
});
