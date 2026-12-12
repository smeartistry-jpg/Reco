// Run the full simulation study and write results to sim-results/.
//   node examples/simulate.ts            (5 seeds)
//   node examples/simulate.ts --seeds 10 --scenario baseline
import { mkdirSync, writeFileSync } from 'node:fs';
import { runExperiment, ENGINE_VARIANTS, BASELINE_ARMS, AUTO_ASSIGN_ARMS, type ArmResult } from '../src/sim/index.ts';
import { SCENARIOS } from '../src/sim/world.ts';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const nSeeds = Number(arg('seeds') ?? 5);
const seeds = Array.from({ length: nSeeds }, (_, i) => i + 1);
const scenarios = arg('scenario') ? [arg('scenario')!] : Object.keys(SCENARIOS);
const t0 = Date.now();
const progress = (d: number, t: number, l: string) => process.stderr.write(`\r${d}/${t} ${l}`.padEnd(60));

const main = runExperiment({ seeds, scenarios, arms: [...ENGINE_VARIANTS, ...BASELINE_ARMS], onProgress: progress });
const thresholds = runExperiment({ seeds, scenarios: scenarios.filter((s) => ['baseline', 'cold_start', 'drift'].includes(s)), arms: AUTO_ASSIGN_ARMS, onProgress: progress });
process.stderr.write(`\ndone in ${((Date.now() - t0) / 1000).toFixed(1)}s\n`);

mkdirSync('sim-results', { recursive: true });
writeFileSync('sim-results/results.json', JSON.stringify({ seeds, generatedAt: new Date().toISOString(), main, thresholds }, null, 2));

const f = (r: ArmResult, k: string, pct = true) => {
  const m = r.metrics[k];
  return pct ? `${(m.mean * 100).toFixed(1)}% ±${(((m.hi - m.lo) / 2) * 100).toFixed(1)}` : `${m.mean} ±${((m.hi - m.lo) / 2).toFixed(3)}`;
};
const lines: string[] = [`# Simulation results (${nSeeds} seeds)`, ''];
for (const sc of scenarios) {
  lines.push(`## ${sc}: ${SCENARIOS[sc].description}`, '', '| policy | good outcome | completed | regret (good) | avg price | tags (offer share / good rate) |', '|---|---|---|---|---|---|');
  for (const r of main.filter((x) => x.scenario === sc)) {
    const tags = Object.entries(r.tags).filter(([t]) => t !== 'newcomer').map(([t, v]) => `${t} ${(v.offerShare * 100).toFixed(1)}% / ${(v.goodRate * 100).toFixed(0)}%`).join(', ');
    lines.push(`| ${r.arm} | ${f(r, 'goodRate')} | ${f(r, 'completionRate')} | ${f(r, 'avgGoodRegret', false)} | ₦${Math.round(r.metrics.avgPriceCents.mean / 100).toLocaleString()} | ${tags} |`);
  }
  lines.push('');
}
lines.push('## Auto-assign rules', '', '| scenario | rule | auto rate | auto failures | good outcome |', '|---|---|---|---|---|');
for (const r of thresholds) lines.push(`| ${r.scenario} | ${r.arm.replace('engine_', '')} | ${f(r, 'autoRate')} | ${f(r, 'autoFailRate')} | ${f(r, 'goodRate')} |`);
writeFileSync('sim-results/summary.md', lines.join('\n') + '\n');
console.log(lines.join('\n'));
