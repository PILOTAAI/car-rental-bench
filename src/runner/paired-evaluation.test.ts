import { describe, expect, it } from 'vitest';
import { createReferenceOperator, trivialOperator } from '../operators/index.js';
import { SPRINT } from '../sim/config.js';
import { makeBundle } from './bundle.js';
import { compareOperations } from './paired-evaluation.js';

describe('matched development comparison', () => {
  it('computes cluster uncertainty with two seeds and rejects independently valid but unpaired populations', async () => {
    const config = { ...SPRINT, horizonDays: 5 };
    const candidates = await Promise.all(
      [1, 2].map((seed) => makeBundle({ seed, config, operator: trivialOperator, attempt: 1 })),
    );
    const references = await Promise.all(
      [1, 2].map((seed) =>
        makeBundle({ seed, config, operator: createReferenceOperator(), attempt: 1 }),
      ),
    );
    const comparison = await compareOperations(
      candidates.map((b) => b.cell),
      candidates,
      references.map((b) => b.cell),
      references,
    );
    expect(comparison.verified).toBe(true);
    expect(comparison.groups[0]?.netAssetsConfidence95Pence).toHaveLength(2);
    expect(comparison.groups[0]?.pairEvidence).toHaveLength(2);
    const subset = references.slice(1);
    expect(
      (
        await compareOperations(
          candidates.map((b) => b.cell),
          candidates,
          subset.map((b) => b.cell),
          subset,
        )
      ).reasons,
    ).toContain('paired population mismatch');
  });

  it('pairs exact opening worlds and publishes economic and service differences, while refusing missing and mismatched cells', async () => {
    const config = { ...SPRINT, horizonDays: 7 };
    const reference = await makeBundle({
      seed: 44,
      config,
      operator: createReferenceOperator(),
      attempt: 1,
    });
    const candidate = await makeBundle({ seed: 44, config, operator: trivialOperator, attempt: 1 });
    const result = await compareOperations(
      [candidate.cell],
      [candidate],
      [reference.cell],
      [reference],
    );
    expect(result.verified).toBe(true);
    expect(result.groups[0]?.pairs).toBe(1);
    expect(result.groups[0]?.metricId).toBe('COM08');
    expect(result.groups[0]?.meanNetAssetsDeltaPence).toBe(
      candidate.report.netWorthDeltaPence - reference.report.netWorthDeltaPence,
    );
    expect(
      (await compareOperations([candidate.cell], [], [reference.cell], [reference])).verified,
    ).toBe(false);
    expect(
      (
        await compareOperations(
          [candidate.cell],
          [candidate],
          [{ ...reference.cell, seed: 45 }],
          [reference],
        )
      ).verified,
    ).toBe(false);
    expect(
      (await compareOperations([candidate.cell], [candidate], [candidate.cell], [candidate]))
        .verified,
    ).toBe(false);
  });
});
