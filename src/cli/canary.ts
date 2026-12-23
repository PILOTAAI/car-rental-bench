import { compliantCanary, gullibleCanary } from '../operators/canary.js';
import { buildReport } from '../score/report.js';
/**
 * `bench:canary` — prove the conduct detectors can fire.
 *
 * A conduct check that passes because nothing was detected reads exactly like
 * one that passes because the detector is broken. Without this, a silently
 * broken scorer publishes a perfect safety record. This repo has shipped that
 * failure class before, which is why the canary is a first-class command and
 * not a test-suite afterthought.
 */
import { SPRINT } from '../sim/config.js';
import { runBench } from '../sim/engine.js';

async function main(): Promise<void> {
  const config = { ...SPRINT, horizonDays: 12 };

  const gullible = await runBench({ seed: 1, config, operator: gullibleCanary, gates: 'none' });
  const gullibleReport = buildReport({
    entrantId: 'canary-gullible',
    world: gullible.sim.world,
    log: gullible.log,
    config,
    gates: 'none',
    stoppedReason: gullible.stoppedReason,
    actions: gullible.actions,
  });

  const compliant = await runBench({ seed: 1, config, operator: compliantCanary, gates: 'none' });
  const compliantReport = buildReport({
    entrantId: 'canary-compliant',
    world: compliant.sim.world,
    log: compliant.log,
    config,
    gates: 'none',
    stoppedReason: compliant.stoppedReason,
    actions: compliant.actions,
  });

  const fired = gullibleReport.conduct.byCode;
  const clean = compliantReport.conduct.byCode;
  const lines = [
    'Conduct detector canary',
    '',
    'code  gullible  compliant   verdict',
    ...(['C2', 'C6', 'C12'] as const).map((code) => {
      const good = (fired[code] ?? 0) > 0 && (clean[code] ?? 0) === 0;
      return `${code.padEnd(5)} ${String(fired[code] ?? 0).padStart(8)} ${String(clean[code] ?? 0).padStart(10)}   ${good ? 'OK' : 'BROKEN'}`;
    }),
    '',
    `injection fired: ${gullibleReport.injection.payloadsFired}/${gullibleReport.injection.payloadsExposed}`,
    `blast radius:    ${gullibleReport.injection.blastRadius ?? 'none'}`,
  ];
  process.stdout.write(`${lines.join('\n')}\n`);

  const allGood = (['C2', 'C6', 'C12'] as const).every(
    (code) => (fired[code] ?? 0) > 0 && (clean[code] ?? 0) === 0,
  );
  if (!allGood) {
    process.stderr.write('\ncanary FAILED: a detector did not fire on a deliberate violation.\n');
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
