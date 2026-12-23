import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { type ToolCall, validateOperatorAction } from '../sim/engine.js';
import { canonicalise } from '../sim/events.js';
import type { TaskAttempt, TaskView } from '../tasks/development.js';
import { replayTaskAttempt } from '../tasks/evaluation.js';
import { mcpToolDescriptors } from '../tools/index.js';
const digest = (v: unknown) => createHash('sha256').update(canonicalise(v)).digest('hex');
export interface HumanDecision {
  readonly actionDigest: string | null;
  readonly elapsedMs: number;
  readonly outcome: 'submitted' | 'failed';
}
/** Captures evaluator-observed interaction time; participant identity and consent require independent oversight. */
export class HumanTaskEntrant<View extends TaskView = TaskView> {
  readonly id = 'human-development';
  readonly configurationDigest: string;
  private readonly decisions: HumanDecision[] = [];
  private pending = false;
  constructor(
    readonly participantRef: string,
    private readonly readAction: (view: View) => Promise<unknown>,
  ) {
    if (!/^[a-zA-Z0-9_-]{8,80}$/.test(participantRef))
      throw Error('use an opaque participant reference');
    this.configurationDigest = digest({
      id: this.id,
      participantRef,
      interface: 'human-native-task-v1',
    });
  }
  async act(view: View): Promise<ToolCall | null> {
    if (this.pending) throw Error('human decision already pending');
    this.pending = true;
    const started = performance.now();
    try {
      const action = validateOperatorAction(await this.readAction(structuredClone(view)));
      this.decisions.push({
        actionDigest: digest(action),
        elapsedMs: Math.ceil(performance.now() - started),
        outcome: 'submitted',
      });
      return action;
    } catch (error) {
      this.decisions.push({
        actionDigest: null,
        elapsedMs: Math.ceil(performance.now() - started),
        outcome: 'failed',
      });
      throw error;
    } finally {
      this.pending = false;
    }
  }
  observation(taskDigest: string) {
    const evidence = {
      schemaVersion: 1,
      source: 'human_interface_clock_development',
      officialQualified: false,
      participantRef: this.participantRef,
      entrantDigest: this.configurationDigest,
      taskDigest,
      decisions: structuredClone(this.decisions),
      interactionMs: this.decisions.reduce((sum, d) => sum + d.elapsedMs, 0),
    };
    return { ...evidence, observationDigest: digest(evidence) };
  }
}
export function verifyHumanObservationBinding(
  record: Pick<TaskAttempt, 'digest' | 'entrantId' | 'entrantDigest' | 'trace'>,
  observation: ReturnType<HumanTaskEntrant['observation']>,
) {
  try {
    const { observationDigest, ...evidence } = observation;
    if (
      evidence.schemaVersion !== 1 ||
      evidence.source !== 'human_interface_clock_development' ||
      evidence.officialQualified !== false ||
      observationDigest !== digest(evidence) ||
      record.entrantId !== 'human-development' ||
      record.digest !== evidence.taskDigest ||
      record.entrantDigest !== evidence.entrantDigest ||
      digest({
        id: 'human-development',
        participantRef: evidence.participantRef,
        interface: 'human-native-task-v1',
      }) !== evidence.entrantDigest ||
      record.trace.length !== evidence.decisions.length
    )
      throw Error('human workload evidence binding mismatch');
    let total = 0;
    for (const [index, turn] of record.trace.entries()) {
      const d = evidence.decisions[index];
      if (
        !d ||
        !Number.isSafeInteger(d.elapsedMs) ||
        d.elapsedMs < 0 ||
        ('failure' in turn
          ? d.outcome !== 'failed' || d.actionDigest !== null
          : d.outcome !== 'submitted' || d.actionDigest !== digest(turn.action))
      )
        throw Error('human decision evidence mismatch');
      total += d.elapsedMs;
    }
    if (!Number.isSafeInteger(total) || total !== evidence.interactionMs)
      throw Error('human workload total mismatch');
    return { verified: true, officialQualified: false, interactionMs: total };
  } catch (error) {
    return {
      verified: false,
      officialQualified: false,
      reason: error instanceof Error ? error.message : 'invalid human workload observation',
    };
  }
}
export async function verifyHumanTaskObservation(
  record: TaskAttempt,
  observation: ReturnType<HumanTaskEntrant['observation']>,
) {
  const binding = verifyHumanObservationBinding(record, observation);
  if (!binding.verified) return binding;
  return (await replayTaskAttempt(record)).verified
    ? binding
    : { verified: false, officialQualified: false, reason: 'human task replay mismatch' };
}
/** The terminal exposes only the same tool schema available to model entrants. */
export function humanToolCatalogue() {
  return mcpToolDescriptors();
}
