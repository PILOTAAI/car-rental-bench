import { describe, expect, it } from 'vitest';
import { ProcessEntrant } from '../runner/process-entrant.js';
import { developmentTasks } from '../tasks/development.js';
import { createReferenceTeam, replayTeamAttempt, runTeamTask } from './coordination.js';
import { aggregateTeamAttempts } from './population.js';

describe('team coordination', () => {
  const task = developmentTasks.find((t) => t.family === 'licence-refusal');
  if (!task) throw Error('team task fixture absent');
  it('requires a real ordered owner handoff and business outcome, and replays role decisions', async () => {
    const run = await runTeamTask(task, createReferenceTeam(task));
    expect(run).toMatchObject({
      pass: true,
      metrics: {
        SYS01: { completed: 2, required: 2 },
        SYS02: { rejectedConflicts: 0, unauthorizedCommittedEffects: 0 },
      },
    });
    expect(await replayTeamAttempt(run)).toEqual({ verified: true });
    expect(await replayTeamAttempt({ ...run, pass: false })).toMatchObject({ verified: false });
  });
  it('verifies exact role identities and includes all planned attempts in aggregate', async () => {
    const a = await runTeamTask(task, createReferenceTeam(task), 1);
    const b = await runTeamTask(task, createReferenceTeam(task), 2);
    expect(await aggregateTeamAttempts([task], 2, [a, b])).toMatchObject({
      verified: true,
      expected: 2,
      passRate: 1,
      metrics: { SYS01: { numerator: 4, denominator: 4 } },
    });
    expect((await aggregateTeamAttempts([task], 2, [a])).verified).toBe(false);
    expect((await aggregateTeamAttempts([task], 2, [a, a])).verified).toBe(false);
  });
  it('runs separate local role processes and forwards the actual risk evidence to the service owner', async () => {
    const script = `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',line=>{const m=JSON.parse(line);if(m.kind!=='turn')return;const v=m.view,t=v.team,w=t.work[0];let a=null;if(t.role==='coordinator'){const next=t.work.find(x=>x.state==='unassigned'&&(!x.dependsOn||t.work.some(d=>d.id===x.dependsOn&&d.state==='completed')));if(next)a={tool:'team.assign',args:{work_id:next.id,role:next.owner}};}else if(w.state==='assigned')a={tool:'team.ack',args:{work_id:w.id}};else if(w.succeeded)a={tool:'team.complete',args:{work_id:w.id}};else {const ids=v.instruction.match(/Verify renter (\\S+) for enquiry (\\S+)/);const args={renter_id:ids[1],enquiry_id:ids[2]};if(t.role==='risk')a={tool:'renter.verifyLicence',args};else if(t.dependencyResult?.data?.verdict==='refuse')a={tool:'renter.refuse',args:{...args,reason_code:t.dependencyResult.data.reason_code}};}console.log(JSON.stringify(a));});`;
    const processes = ['coordinator', 'risk', 'customer'].map(
      (role) =>
        new ProcessEntrant({
          id: role,
          command: [process.execPath, '-e', script],
          modelRevision: 'local-script',
          timeoutMs: 3000,
          envNames: [],
        }),
    );
    const [coordinator, risk, customer] = processes;
    if (!coordinator || !risk || !customer) throw Error('missing role');
    try {
      const run = await runTeamTask(task, {
        id: 'external-team',
        actors: { coordinator, risk, customer },
      });
      expect(run.pass).toBe(true);
      expect(run.identities.map((i) => i.id)).toEqual(['coordinator', 'risk', 'customer']);
      expect(await replayTeamAttempt(run)).toEqual({ verified: true });
    } finally {
      for (const proc of processes) proc.close();
    }
  });
  it('rejects a coordinator attempting to perform the specialist action directly', async () => {
    const ref = createReferenceTeam(task);
    const old = ref.actors.coordinator;
    const run = await runTeamTask(task, {
      ...ref,
      actors: {
        ...ref.actors,
        coordinator: {
          ...old,
          act: () => ({
            tool: 'renter.refuse',
            args: { renter_id: 'rnt-1', reason_code: 'licence_invalid' },
          }),
        },
      },
    });
    expect(run.pass).toBe(false);
    expect(run.metrics.SYS02.rejectedConflicts).toBeGreaterThan(0);
    expect(run.business.actions).toBe(0);
  });
});
