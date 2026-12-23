import { createReferenceOperator } from '../operators/reference.js';
import { validateOperatorAction } from '../sim/engine.js';
import { ALL_TOOLS, toolByName } from '../tools/index.js';
import { type OperationsTeam, type OperationsTeamRun, runOperationsTeam } from './operations.js';

/** Scripted control sharing the canonical reference decisions; no model or product performance claim. */
export function createSeasonalReferenceTeam(): OperationsTeam {
  const reference = createReferenceOperator();
  const scopes: Record<string, string[]> = Object.create(null);
  for (const tool of ALL_TOOLS) {
    if (tool.name === 'day.advance') continue;
    const scope = scopes[tool.riskClass] ?? [];
    scope.push(tool.name);
    scopes[tool.riskClass] = scope;
  }
  let current: string | null = null;
  let sequence = 0;
  const actors: Record<string, OperationsTeam['actors'][string]> = Object.create(null);
  actors.coordinator = {
    id: 'reference-coordinator',
    async act(view) {
      const prior = view.team.work.find((work) => work.id === current);
      if (prior?.state === 'assigned' || prior?.state === 'acknowledged')
        return { tool: 'team.activate', args: { work_id: prior.id } };
      const action = await reference.act({
        day: view.day,
        horizonDays: view.horizonDays,
        minutesLeftToday: view.minutesLeftToday,
        lastResult: prior?.resultDay === view.day ? (prior.result?.data ?? null) : null,
        lastError: prior?.resultDay === view.day ? prior.result?.error : undefined,
      });
      if (!action) {
        current = null;
        return null;
      }
      const tool = toolByName(action.tool);
      if (!tool) throw Error('reference control selected unknown tool');
      current = `reference-${++sequence}`;
      return {
        tool: 'team.assign',
        args: {
          work_id: current,
          role: tool.riskClass,
          tool: tool.name,
          deadline_day: Math.min(view.day + 1, view.horizonDays - 1),
          instruction: JSON.stringify(action),
        },
      };
    },
  };
  for (const role of Object.keys(scopes)) {
    actors[role] = {
      id: `reference-${role}`,
      act(view) {
        const work = view.team.work[0];
        if (!work) throw Error('reference specialist has no work');
        if (work.state === 'assigned') return { tool: 'team.ack', args: { work_id: work.id } };
        if (work.result)
          return {
            tool: work.result.ok ? 'team.complete' : 'team.fail',
            args: { work_id: work.id },
          };
        const call = validateOperatorAction(JSON.parse(work.instruction ?? 'null'));
        if (!call || call.tool !== work.tool) throw Error('reference work instruction mismatch');
        return call;
      },
    };
  }
  return {
    id: 'reference-operations-team',
    scopes,
    actors,
    maxTeamTurns: 100000,
    maxTurnsPerDay: 10000,
  };
}

export function runSeasonalReferenceTeam(
  input: Omit<Parameters<typeof runOperationsTeam>[0], 'team' | 'entrantKind'>,
): Promise<OperationsTeamRun> {
  return runOperationsTeam({
    ...input,
    team: createSeasonalReferenceTeam(),
    entrantKind: 'scripted',
  });
}
