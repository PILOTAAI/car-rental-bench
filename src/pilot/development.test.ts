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
