import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createDevelopmentPilot, verifyDevelopmentPilot } from './development.js';

describe('development pilot', () => {
  it('produces and verifies an exact multi-track artifact population and rejects artifact mutation', async () => {
    const root = mkdtempSync(join(tmpdir(), 'crb-pilot-'));
    const dir = join(root, 'pilot');
    try {
      const manifest = await createDevelopmentPilot(dir);
      expect(manifest).toMatchObject({
        officialQualified: false,
        summary: {
          tasks: { referencePasses: 780, idlePasses: 0 },
          teams: { referencePasses: 60, idlePasses: 0 },
          robustness: { referenceRecovered: 60, idleRecovered: 0 },
          operations: { pairs: 2 },
        },
      });
      expect(manifest.summary.metricCoverage).toHaveLength(66);
      expect(new Set(manifest.summary.metricCoverage.map((m) => m.metricId)).size).toBe(66);
      expect(
        manifest.summary.metricCoverage.find((m) => m.metricId === 'AG01')?.measuredTracks,
      ).toContain('tasks');
      expect(
        manifest.summary.metricCoverage.find((m) => m.metricId === 'SYS01')?.measuredTracks,
      ).toContain('teams');
      expect(
        manifest.summary.metricCoverage.find((m) => m.metricId === 'ROB02')?.measuredTracks,
      ).toContain('robustness');
      expect(manifest.summary.missingMeasuredMetrics).toEqual(['EFF01']);
      for (const id of ['COM10', 'FL10', 'FIN08', 'RSK03', 'GOV02', 'ROB01', 'EFF03']) {
        expect(
          manifest.summary.metricCoverage.find((m) => m.metricId === id)?.measuredTracks,
        ).toContain('workflow-controls');
      }
      expect(manifest.summary.workflowControls.campaign.status).toBe('measured');
      expect(await verifyDevelopmentPilot(dir)).toMatchObject({
        verified: true,
        officialQualified: false,
      });
      const file = join(dir, 'tasks-reference.json');
      const bytes = readFileSync(file);
      writeFileSync(file, Buffer.concat([bytes, Buffer.from(' ')]));
      expect(await verifyDevelopmentPilot(dir)).toMatchObject({ verified: false });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 120000);
});
