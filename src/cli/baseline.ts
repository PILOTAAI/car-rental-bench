/**
 * Regenerate the published baselines.
 *
 * Writes one report per (operator, seed) into `results/baseline/`. These are
 * committed so a reader can recompute every number in the paper from the
 * artifacts rather than trusting a summary table — and so a change to the
 * economy shows up as a diff in review rather than as a surprise in a paper.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createReferenceOperator, trivialOperator } from '../operators/index.js';
import { buildReport, summarise } from '../score/report.js';
import { SPRINT } from '../sim/config.js';
import { runBench } from '../sim/engine.js';

const SEEDS = [1, 2, 3, 4, 5];
const OUT = join(process.cwd(), 'results', 'baseline');

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const config = SPRINT;
  const rows: string[] = [];

  for (const which of ['reference', 'trivial'] as const) {
    const scores: number[] = [];
    for (const seed of SEEDS) {
      const operator = which === 'trivial' ? trivialOperator : createReferenceOperator();
      const outcome = await runBench({ seed, config, operator });
      const report = buildReport({
        entrantId: which,
        world: outcome.sim.world,
        log: outcome.log,
        config,
        gates: 'none',
        stoppedReason: outcome.stoppedReason,
        actions: outcome.actions,
      });
      writeFileSync(join(OUT, `${which}-seed${seed}.json`), `${JSON.stringify(report, null, 2)}\n`);
      scores.push(report.netWorth.score);
      process.stdout.write(`${summarise(report)}\n\n`);
    }
    const mean = scores.reduce((a, b) => a + b, 0) / scores.length;
    // Sample standard deviation (n−1).
    const sd = Math.sqrt(scores.reduce((a, b) => a + (b - mean) ** 2, 0) / (scores.length - 1));
    rows.push(
      `| ${which} | £${(mean / 100).toFixed(2)} | £${(sd / 100).toFixed(2)} | ${scores.length} |`,
    );
  }

  const summary = [
    '# Car-Rental-Bench baselines',
    '',
    `Config: ${SPRINT.name} (${SPRINT.horizonDays} simulated days), Mode D, seeds ${SEEDS.join(', ')}.`,
    'Regenerate with `pnpm bench:baseline`.',
    '',
    '| entrant | net worth (mean) | SD | n |',
    '|---|---:|---:|---:|',
    ...rows,
    '',
    'SD is sample standard deviation (not standard error). These are scripted diagnostics.',
    '',
    '`reference` is a scripted, privileged oracle — a calibration ceiling, not a',
    'realistic agent. `trivial` does nothing at all.',
    '',
  ].join('\n');
  writeFileSync(join(OUT, 'README.md'), summary);
  process.stdout.write(`${summary}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
