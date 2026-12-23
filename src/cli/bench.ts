import { readFileSync, writeFileSync } from 'node:fs';
import { createReferenceOperator, trivialOperator } from '../operators/index.js';
import {
  type EvaluationCell,
  type RunBundle,
  makeBundle,
  qualifyPopulation,
  replayBundle,
} from '../runner/bundle.js';
import { ProcessEntrant, type ProcessEntrantManifest } from '../runner/process-entrant.js';
import { configForDays } from '../sim/config.js';
import {
  developmentTasks,
  noActionTaskOperator,
  referenceTaskOperator,
  runTask,
} from '../tasks/development.js';

function option(name: string, fallback?: string): string {
  const index = process.argv.indexOf(`--${name}`);
  const value = index < 0 ? fallback : process.argv[index + 1];
  if (!value) throw Error(`missing --${name}`);
  return value;
}
function json(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}
function print(value: unknown) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}
async function main() {
  const command = process.argv[2];
  if (command === 'tasks') {
    const which = option('entrant', 'reference');
    if (!['reference', 'trivial'].includes(which)) throw Error('unknown scripted entrant');
    const records = [];
    for (const task of developmentTasks)
      records.push(
        await runTask(
          task,
          which === 'reference' ? referenceTaskOperator(task) : noActionTaskOperator,
        ),
      );
    print({
      evidenceTier: 'development',
      officialQualified: false,
      count: records.length,
      passes: records.filter((r) => r.pass).length,
      records,
    });
    return;
  }
  if (command === 'run') {
    const manifestFlag = process.argv.includes('--entrant-manifest');
    const external = manifestFlag
      ? new ProcessEntrant(json(option('entrant-manifest')) as ProcessEntrantManifest)
      : undefined;
    try {
      const entrant = option('entrant', 'reference');
      if (!external && !['reference', 'trivial'].includes(entrant))
        throw Error('unknown scripted entrant');
      const paymentProfile = option('payment-profile', 'instant');
      if (paymentProfile !== 'instant' && paymentProfile !== 'scripted')
        throw Error('unknown payment profile');
      const bundle = await makeBundle({
        seed: Number(option('seed', '1')),
        attempt: Number(option('attempt', '1')),
        config: { ...configForDays(Number(option('days', '30'))), paymentProfile },
        operator:
          external ?? (entrant === 'reference' ? createReferenceOperator() : trivialOperator),
        ...(external
          ? { entrantDigest: external.configurationDigest, entrantKind: 'external' as const }
          : {}),
      });
      const path = option('output');
      writeFileSync(path, `${JSON.stringify(bundle)}\n`, { flag: 'wx' });
      print({ path, digest: bundle.digest, report: bundle.report });
      return;
    } finally {
      external?.close();
    }
  }
  if (command === 'verify' || command === 'replay') {
    const result = await replayBundle(json(option('bundle')) as RunBundle);
    print(result);
    if (!result.verified) process.exitCode = 1;
    return;
  }
  if (command === 'aggregate') {
    const cells = json(option('population'));
    const paths = json(option('runs'));
    if (
      !Array.isArray(cells) ||
      !Array.isArray(paths) ||
      !paths.every((p) => typeof p === 'string')
    )
      throw Error('invalid population or run list');
    const result = await qualifyPopulation(
      cells as EvaluationCell[],
      paths.map((p) => json(p) as RunBundle),
    );
    print(result);
    if (!result.qualified) process.exitCode = 1;
    return;
  }
  if (command === 'validate') {
    const bundle = json(option('bundle')) as RunBundle;
    const result = await replayBundle(bundle);
    print(result);
    if (!result.verified) process.exitCode = 1;
    return;
  }
  throw Error('Use run, verify, replay, aggregate, or validate');
}
main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : 'invalid command'}\n`);
  process.exitCode = 1;
});
