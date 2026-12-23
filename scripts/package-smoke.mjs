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
  const teamProcess = join(consumer, 'operations-team-actor.mjs');
  writeFileSync(teamProcess, `
    import { createInterface } from 'node:readline';
    for await (const line of createInterface({input:process.stdin})) {
      const request=JSON.parse(line);if(request.kind!=='turn')continue;
      const view=request.view;const item=view.team.work[0];let action=null;
      if(view.team.role==='coordinator'){
        if(!item)action={tool:'team.assign',args:{work_id:'read-fleet',role:'fleet',tool:'fleet.list',deadline_day:0}};
        else if(item.state==='assigned')action={tool:'team.activate',args:{work_id:item.id}};
      }else if(item?.state==='assigned')action={tool:'team.ack',args:{work_id:item.id}};
      else if(item?.succeeded)action={tool:'team.complete',args:{work_id:item.id}};
      else if(item)action={tool:'fleet.list',args:{}};
      console.log(JSON.stringify(action));
    }
  `);
  const actor = id => ({id,command:[process.execPath,teamProcess],modelRevision:'synthetic-process-control',timeoutMs:5000,envNames:[]});
  writeFileSync(join(consumer,'operations-team.json'),JSON.stringify({id:'team-smoke',maxTeamTurns:20,maxTurnsPerDay:10,scopes:{fleet:['fleet.list']},actors:{coordinator:actor('coordinator'),fleet:actor('fleet')}}));
  const teamRun=JSON.parse(run(bin,['team-operations-run','--days','2','--team-manifest','operations-team.json','--output','operations-team-run.json'],consumer));
  assert.equal(teamRun.metrics.SYS01.completed,1);
  assert.equal(teamRun.metrics.SYS02.forwardedBusinessActions,1);
  assert.equal(JSON.parse(run(bin,['team-operations-verify','--bundle','operations-team-run.json'],consumer)).verified,true);
  const seasonalReference=JSON.parse(run(bin,['team-reference-run','--days','1','--seed','42','--output','seasonal-control.json'],consumer));
  assert.ok(seasonalReference.metrics.SYS01.completed>0);
  assert.equal(JSON.parse(run(bin,['team-operations-verify','--bundle','seasonal-control.json'],consumer)).verified,true);
  run(bin, ['robustness-tasks', '--task', 'reservation.1', '--attempts', '2', '--output', 'faults.json'], consumer);
  assert.equal(JSON.parse(run(bin, ['robustness-verify', '--bundle', 'faults.json'], consumer)).verified, true);
  // Exercise the installed model-only Tasks command without credentials or network.
  const mockProvider = join(consumer, 'mock-provider.mjs');
  writeFileSync(mockProvider, `
    process.env.CRB_PACKAGE_TEST_KEY = 'synthetic-package-test';
    globalThis.fetch = async (url) => {
      if (url !== 'https://api.together.ai/v1/chat/completions') throw Error('unexpected provider URL');
      return new Response(JSON.stringify({id:'package-test',model:'synthetic-test-model',choices:[{finish_reason:'stop',message:{content:'{"action":null}'}}],usage:{prompt_tokens:10,completion_tokens:1,total_tokens:11}}));
    };
  `);
  writeFileSync(join(consumer, 'provider.json'), JSON.stringify({
    id:'package-test', provider:'together', model:'synthetic-test-model', timeoutMs:1000,
    maxRequests:1, maxOutputTokens:100, maxObservedTokens:1000, contextTurns:0,
    rateSource:'https://example.com/synthetic-rates', rateEffectiveDate:'2026-12-23',
    rates:{inputMicroUsdPerMillion:1000000,cachedInputMicroUsdPerMillion:1000000,cacheCreationMicroUsdPerMillion:1000000,outputMicroUsdPerMillion:1000000},
    maxEstimatedMicroUsd:1000,
  }));
  const providerResult = JSON.parse(run(process.execPath, [
    '--import', mockProvider, join(installed, 'dist/src/cli/bench.js'),
    'provider-task', '--task', 'approved-disposal.1', '--provider-manifest', 'provider.json',
    '--provider-key-env', 'CRB_PACKAGE_TEST_KEY', '--output', 'model-task.json',
    '--provider-usage-output', 'model-usage.json',
  ], consumer));
  assert.equal(providerResult.officialQualified, false);
  assert.equal(providerResult.pass, false);
  assert.equal(providerResult.observedProviderUsage.estimatedMicroUsd, 11);
  assert.equal(providerResult.observedProviderUsage.inputTokens, 10);
  assert.equal(JSON.parse(run(bin, ['provider-usage-verify', '--bundle', 'model-task.json', '--usage', 'model-usage.json'], consumer)).verified, true);
  const providerActor = JSON.parse(readFileSync(join(consumer, 'provider.json'), 'utf8'));
  writeFileSync(join(consumer, 'provider-team.json'), JSON.stringify({
    id:'provider-team-smoke',maxTeamTurns:10,maxTurnsPerDay:10,scopes:{fleet:['fleet.list']},
    actors:{coordinator:{...providerActor,id:'metered-coordinator'},fleet:{...providerActor,id:'metered-fleet'}},
    budget:{requests:2,observedTokens:2000,estimatedMicroUsd:2000},
  }));
  writeFileSync(join(consumer, 'provider-team-keys.json'),JSON.stringify({coordinator:'CRB_PACKAGE_TEST_KEY',fleet:'CRB_PACKAGE_TEST_KEY'}));
  const providerTeamResult = JSON.parse(run(process.execPath, [
    '--import', mockProvider, join(installed, 'dist/src/cli/bench.js'), 'team-provider-run',
    '--days','1','--team-manifest','provider-team.json','--role-key-environments','provider-team-keys.json','--output','metered-team.json',
  ],consumer));
  assert.equal(providerTeamResult.verified,true);
  assert.equal(providerTeamResult.requests,1);
  assert.equal(providerTeamResult.estimatedMicroUsd,11);
  assert.equal(JSON.parse(run(bin,['team-provider-verify','--bundle','metered-team.json'],consumer)).verified,true);
  const familyPlan = JSON.parse(run(bin, ['provider-family-plan'], consumer));
  assert.equal(familyPlan.tasks.length, 40);
  assert.equal(new Set(familyPlan.tasks.map(task => task.family)).size, 40);
  writeFileSync(join(consumer, 'participants.json'), JSON.stringify(['participant-a','participant-b']));
  const humanPlan = JSON.parse(run(bin, ['human-family-plan','--participants','participants.json','--attempts','2'], consumer));
  assert.equal(humanPlan.cells.length, 80);
  assert.equal(new Set(humanPlan.cells.filter(cell => cell.taskId === humanPlan.cells[0].taskId).map(cell => cell.participantRef)).size, 2);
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
