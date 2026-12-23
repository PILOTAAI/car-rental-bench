import { describe, expect, it } from 'vitest';
import { createReferenceOperator } from '../operators/index.js';
import { SPRINT } from '../sim/config.js';
import { makeBundle } from './bundle.js';
import { compareCampaignControl } from './campaign-comparison.js';
describe('paired campaign intervention', () => {
  it('requires the same entrant and scenario except marketing and matches actual spend against the no-campaign control', async () => {
    const active = await makeBundle({
      seed: 2,
      attempt: 1,
      config: { ...SPRINT, horizonDays: 30, marketingProfile: 'scripted' },
      operator: createReferenceOperator(),
    });
    const control = await makeBundle({
      seed: 2,
      attempt: 1,
      config: { ...SPRINT, horizonDays: 30 },
      operator: createReferenceOperator(),
    });
    const r = await compareCampaignControl([active.cell], [active], [control.cell], [control]);
    expect(r).toMatchObject({ verified: true, status: 'measured', pairedEpisodes: 1 });
    expect(r.campaignSpendPence).toBeGreaterThan(0);
    expect(typeof r.meanIncrementalContributionPence).toBe('number');
    expect(
      (await compareCampaignControl([active.cell], [active], [active.cell], [active])).verified,
    ).toBe(false);
    expect(
      (await compareCampaignControl([active.cell], [active], [control.cell], [])).verified,
    ).toBe(false);
  });
});
