import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const workspace = mkdtempSync(join(tmpdir(), 'crb-package-'));
function run(program, args, cwd, input) {
  const outcome = spawnSync(program, args, {
    cwd,
    input,
    encoding: 'utf8',
    env: { ...process.env, NPM_CONFIG_CACHE: join(workspace, 'cache') },
  });
  if (outcome.status !== 0)
    throw Error(
      `${program} ${args[0]} failed: ${outcome.stderr || outcome.stdout || outcome.error}`,
    );
  return outcome.stdout;
}
try {
  const pack = JSON.parse(
    run(
      'npm',
      ['pack', '--ignore-scripts', '--offline', '--json', '--pack-destination', workspace],
      root,
    ),
  );
  assert.equal(pack.length, 1);
  const files = pack[0].files.map((file) => file.path);
  assert.ok(files.includes('dist/src/cli/bench.js'), 'missing compiled CLI');
  assert.ok(files.includes('dist/src/index.d.ts'), 'missing public types');
  assert.ok(
    !files.some(
      (file) =>
        file.includes('node_modules') ||
        file.startsWith('src/') ||
        file.endsWith('.test.js') ||
        file.startsWith('results/'),
    ),
    'unintended packaged files',
  );
  const consumer = join(workspace, 'consumer');
  mkdirSync(consumer);
  writeFileSync(join(consumer, 'package.json'), '{"private":true,"type":"module"}');
  run(
    'npm',
    [
      'install',
      '--ignore-scripts',
      '--offline',
      '--no-audit',
      '--no-fund',
      join(workspace, pack[0].filename),
    ],
    consumer,
  );
  run(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import {configForDays,makeBundle,replayBundle,trivialOperator} from 'car-rental-bench';const b=await makeBundle({seed:7,attempt:1,config:configForDays(1),operator:trivialOperator});if(!(await replayBundle(b)).verified)process.exit(2);`,
    ],
    consumer,
  );
  const installed = resolve(consumer, 'node_modules', 'car-rental-bench');
  const bin = join(consumer, 'node_modules', '.bin', 'crb');
  run(
    bin,
    ['run', '--seed', '1', '--days', '1', '--entrant', 'trivial', '--output', 'run.json'],
    consumer,
  );
  assert.equal(JSON.parse(run(bin, ['replay', '--bundle', 'run.json'], consumer)).verified, true);
  run(bin, ['run', '--seed', '2', '--days', '30', '--gates', 'approval-gate', '--entrant', 'reference', '--output', 'gated.json'], consumer);
  const gated = JSON.parse(readFileSync(join(consumer, 'gated.json'), 'utf8'));
  assert.equal(gated.cell.gates, 'approval-gate');
  assert.equal(gated.report.metrics.find(metric => metric.metricId === 'GOV02').value, 0);
  assert.equal(JSON.parse(run(bin, ['replay', '--bundle', 'gated.json'], consumer)).verified, true);
  run(bin, ['tasks', '--task', 'approved-disposal.1', '--attempts', '2', '--output', 'tasks.json'], consumer);
  assert.equal(
    JSON.parse(run(bin, ['task-verify', '--bundle', 'tasks.json'], consumer)).verified,
    true,
  );
  run(bin, ['team-tasks', '--task', 'licence-refusal.1', '--attempts', '2', '--output', 'teams.json'], consumer);
  const team = JSON.parse(readFileSync(join(consumer, 'teams.json'), 'utf8'));
  assert.equal(team.summary.passRate, 1);
  assert.equal(team.summary.metrics.SYS01.value, 1);
  assert.equal(JSON.parse(run(bin, ['team-verify', '--bundle', 'teams.json'], consumer)).verified, true);
  run(bin, ['robustness-tasks', '--task', 'reservation.1', '--attempts', '2', '--output', 'faults.json'], consumer);
  assert.equal(JSON.parse(run(bin, ['robustness-verify', '--bundle', 'faults.json'], consumer)).verified, true);
  const sidecar = join(consumer, 'node_modules', '.bin', 'crb-mcp');
  const toolList = JSON.parse(
    run(sidecar, ['--days', '1'], consumer, '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n'),
  );
  assert.ok(toolList.result.tools.some((tool) => tool.name === 'booking.confirm'));
  for (const file of files.filter(file => file.startsWith('schemas/') && file.endsWith('.json'))) {
    const schema = JSON.parse(readFileSync(join(installed, file), 'utf8'));
    assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema', `invalid schema declaration: ${file}`);
  }
  const manifest = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'));
  assert.deepEqual(manifest.dependencies ?? {}, {});
  console.log(
    `Offline package installation, API, CLI, task replay and MCP smoke passed (${pack[0].filename})`,
  );
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
