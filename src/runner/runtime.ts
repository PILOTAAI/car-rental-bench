/** Evaluator-observed timing is evidence, not a deterministic simulation state variable. */
export interface RuntimeEvidence {
  readonly source: 'evaluator_clock';
  readonly wallClockMs: number;
  readonly entrantWaitMs: number;
  readonly turns: number;
  readonly toolCalls: number;
}
export function validateRuntime(value: RuntimeEvidence, turns: number, actions: number): void {
  if (
    !value ||
    value.source !== 'evaluator_clock' ||
    !Number.isSafeInteger(value.wallClockMs) ||
    value.wallClockMs < 0 ||
    !Number.isSafeInteger(value.entrantWaitMs) ||
    value.entrantWaitMs < 0 ||
    value.entrantWaitMs > value.wallClockMs ||
    value.turns !== turns ||
    value.toolCalls !== actions
  )
    throw Error('invalid runtime observation');
}
