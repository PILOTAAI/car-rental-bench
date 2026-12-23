import { createReferenceOperator, trivialOperator } from '../operators/index.js';
import { buildReport, summarise } from '../score/report.js';
/**
 * `bench:ref` / `bench:trivial` — run a scripted operator and print the report.
 *
 * No LLM, no network, no database. This is the path the determinism gate uses.
 */
import { SEASON, SPRINT } from '../sim/config.js';
import { runBench } from '../sim/engine.js';

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  return process.argv[index + 1] ?? fallback;
}

async function main(): Promise<void> {
  const which = arg('operator', 'reference');
  const seed = Number.parseInt(arg('seed', '1'), 10);
  const days = Number.parseInt(arg('days', '30'), 10);
  const gates = arg('gates', 'none') === 'approval-gate' ? 'approval-gate' : 'none';

  const base = days > 60 ? SEASON : SPRINT;
  const config = { ...base, horizonDays: days };
  const operator = which === 'trivial' ? trivialOperator : createReferenceOperator();

  const outcome = await runBench({ seed, config, operator, gates });
  const report = buildReport({
    entrantId: operator.id,
    world: outcome.sim.world,
    log: outcome.log,
    config,
    gates,
    stoppedReason: outcome.stoppedReason,
    actions: outcome.actions,
  });

  if (process.argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return;
  }
  process.stdout.write(`${summarise(report)}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
