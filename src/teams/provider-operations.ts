import { createHash } from 'node:crypto';
import {
  ProviderEntrant,
  type ProviderManifest,
  verifyProviderMetering,
} from '../operators/provider-entrant.js';
import { canonicalise } from '../sim/events.js';
import {
  type OperationsTeam,
  type OperationsTeamRun,
  replayOperationsTeam,
  runOperationsTeam,
} from './operations.js';

type Budget = {
  readonly requests: number;
  readonly observedTokens: number;
  readonly estimatedMicroUsd: number;
};
export interface ProviderOperationsManifest extends Omit<OperationsTeam, 'actors'> {
  readonly actors: Readonly<Record<string, ProviderManifest>>;
  readonly budget: Budget;
}
type Input = Omit<Parameters<typeof runOperationsTeam>[0], 'team'> & {
  readonly team: ProviderOperationsManifest;
};
type Observation = ReturnType<ProviderEntrant['observation']>;
export interface ProviderOperationsRun {
  readonly schemaVersion: 1;
  readonly manifest: ProviderOperationsManifest;
  readonly run: OperationsTeamRun;
  readonly roleObservations: readonly { role: string; observation: Observation }[];
  readonly officialQualified: false;
  readonly digest: string;
}
const digest = (value: unknown) => createHash('sha256').update(canonicalise(value)).digest('hex');
function checkBudget(team: ProviderOperationsManifest) {
  if (!team || !team.scopes || !team.actors || !team.budget) throw Error('invalid model team');
  const roles = ['coordinator', ...Object.keys(team.scopes)];
  if (
    roles.length < 2 ||
    roles.length > 17 ||
    new Set(roles).size !== roles.length ||
    Object.keys(team.actors).length !== roles.length ||
    !roles.every((role) => Object.hasOwn(team.actors, role))
  )
    throw Error('invalid model role population');
  const total = { requests: 0, observedTokens: 0, estimatedMicroUsd: 0 };
  for (const role of roles) {
    const actor = team.actors[role];
    if (!actor) throw Error('missing model role');
    total.requests += actor.maxRequests;
    total.observedTokens += actor.maxObservedTokens;
    total.estimatedMicroUsd += actor.maxEstimatedMicroUsd;
  }
  for (const key of Object.keys(total) as (keyof Budget)[])
    if (
      !Number.isSafeInteger(total[key]) ||
      total[key] < 1 ||
      !Number.isSafeInteger(team.budget[key]) ||
      total[key] > team.budget[key]
    )
      throw Error('role resource ceilings exceed the shared model team budget');
  return roles;
}
/** Each role is frozen independently; preallocated role ceilings sum within the team resource envelope. */
export async function runProviderOperationsTeam(
  input: Input,
  credential: (role: string) => string,
  transport?: typeof fetch,
): Promise<ProviderOperationsRun> {
  const roles = checkBudget(input.team);
  const actors: Record<string, ProviderEntrant> = Object.create(null);
  for (const role of roles) {
    const manifest = input.team.actors[role];
    if (!manifest) throw Error('missing role manifest');
    actors[role] = new ProviderEntrant(manifest, credential(role), transport);
  }
  const run = await runOperationsTeam({
    ...input,
    entrantKind: 'external',
    team: { ...input.team, actors },
  });
  const roleObservations = roles.map((role) => {
    const entrant = actors[role];
    if (!entrant) throw Error('missing role observation');
    return { role, observation: entrant.observation(run.digest) };
  });
  const payload = {
    schemaVersion: 1 as const,
    manifest: structuredClone(input.team),
    run,
    roleObservations,
    officialQualified: false as const,
  };
  return { ...payload, digest: digest(payload) };
}
function observationTotals(role: string, observation: Observation) {
  return {
    role,
    provider: observation.provider,
    model: observation.model,
    requests: observation.requests,
    inputTokens: observation.inputTokens,
    outputTokens: observation.outputTokens,
    cachedInputTokens: observation.cachedInputTokens,
    cacheCreationInputTokens: observation.cacheCreationInputTokens,
    estimatedMicroUsd: observation.estimatedMicroUsd,
  };
}
export async function verifyProviderOperationsTeam(evidence: ProviderOperationsRun) {
  try {
    const { digest: expectedDigest, ...payload } = evidence;
    const { manifest, run, roleObservations } = evidence;
    const roles = checkBudget(manifest);
    if (
      evidence.schemaVersion !== 1 ||
      evidence.officialQualified !== false ||
      digest(payload) !== expectedDigest ||
      run.teamId !== manifest.id ||
      run.business.cell.entrantKind !== 'external' ||
      run.maxTeamTurns !== manifest.maxTeamTurns ||
      run.maxTurnsPerDay !== manifest.maxTurnsPerDay ||
      canonicalise(run.parallel) !== canonicalise(manifest.parallel) ||
      roles.length !== run.roles.length ||
      roles.length !== roleObservations.length ||
      !(await replayOperationsTeam(run)).verified
    )
      throw Error('invalid metered team evidence');
    const seenRoles = new Set<string>();
    const seenRequests = new Set<string>();
    let identityValid = true;
    let budgetValid = true;
    const rows = [];
    for (const { role, observation } of roleObservations) {
      const identity = run.roles.find((r) => r.role === role);
      const actor = manifest.actors[role];
      if (
        !identity ||
        !actor ||
        seenRoles.has(role) ||
        !roles.includes(role) ||
        canonicalise(identity.tools) !==
          canonicalise(role === 'coordinator' ? [] : manifest.scopes[role]) ||
        canonicalise(actor) !== canonicalise(observation.manifest)
      )
        throw Error('invalid role binding');
      seenRoles.add(role);
      const metering = verifyProviderMetering(
        {
          digest: run.digest,
          entrantId: identity.id,
          entrantDigest: identity.configurationDigest,
          trace: run.trace.filter((turn) => turn.role === role),
        },
        observation,
        true,
      );
      if (!metering.meteringVerified) throw Error('incomplete or invalid role metering');
      identityValid &&= metering.verified;
      budgetValid &&=
        observation.inputTokens + observation.outputTokens <= actor.maxObservedTokens &&
        observation.estimatedMicroUsd <= actor.maxEstimatedMicroUsd &&
        observation.providerRequests.every((r) => r.outputTokens <= actor.maxOutputTokens);
      for (const request of observation.providerRequests) {
        if (seenRequests.has(request.requestId)) throw Error('duplicate team request evidence');
        seenRequests.add(request.requestId);
      }
      rows.push(observationTotals(role, observation));
    }
    const total = {
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      cacheCreationInputTokens: 0,
      estimatedMicroUsd: 0,
    };
    const byModel = new Map<string, typeof total & { provider: string; model: string }>();
    for (const row of rows) {
      const key = canonicalise([row.provider, row.model]);
      const group = byModel.get(key) ?? {
        ...(Object.fromEntries(Object.keys(total).map((k) => [k, 0])) as typeof total),
        provider: row.provider,
        model: row.model,
      };
      for (const metric of Object.keys(total) as (keyof typeof total)[]) {
        total[metric] += row[metric];
        group[metric] += row[metric];
      }
      byModel.set(key, group);
    }
    if (!Object.values(total).every(Number.isSafeInteger)) throw Error('team usage overflow');
    budgetValid &&=
      total.requests <= manifest.budget.requests &&
      total.inputTokens + total.outputTokens <= manifest.budget.observedTokens &&
      total.estimatedMicroUsd <= manifest.budget.estimatedMicroUsd;
    return {
      verified: identityValid && budgetValid,
      meteringVerified: true,
      officialQualified: false,
      identityValid,
      budgetValid,
      ...total,
      estimatedUsd: total.estimatedMicroUsd / 1_000_000,
      byRole: rows,
      byModel: [...byModel.values()],
      costPerCompletedWorkMicroUsd: run.metrics.SYS01.completed
        ? total.estimatedMicroUsd / run.metrics.SYS01.completed
        : null,
      costPerBusinessActionMicroUsd: run.business.report.actions
        ? total.estimatedMicroUsd / run.business.report.actions
        : null,
    };
  } catch {
    return { verified: false, meteringVerified: false, officialQualified: false };
  }
}
