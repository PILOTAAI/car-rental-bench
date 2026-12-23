import { expect, it } from 'vitest';
import { trivialOperator } from '../operators/index.js';
import { SPRINT } from '../sim/config.js';
import { makeBundle } from './bundle.js';
import {
  type CalibrationDataset,
  createCalibrationPlan,
  verifyCalibration,
} from './calibration.js';

it('binds empirical operator records, exact seed clusters, replayed metrics and registered tolerances', async () => {
  const runs = await Promise.all(
    [1, 2].map((seed) =>
      makeBundle({
        seed,
        attempt: 1,
        config: { ...SPRINT, horizonDays: 1 },
        operator: trivialOperator,
      }),
    ),
  );
  const first = runs[0];
  if (!first) throw Error('missing run');
  const metric = first.report.metrics.find((m) => m.metricId === 'FL01');
  if (!metric || metric.value === null) throw Error('missing metric');
  const { seed: _, attempt: __, ...configuration } = first.cell;
  const observed: CalibrationDataset = {
    schemaVersion: 1,
    profileId: 'synthetic-control',
    sourceType: 'synthetic_control',
    sourceDigest: 'a'.repeat(64),
    windowDays: 1,
    rows: ['operator-a', 'operator-b'].map((operatorRef) => ({
      operatorRef,
      metricId: metric.metricId,
      metricVersion: metric.metricVersion,
      unit: metric.unit,
      value: metric.value as number,
      exposure: metric.exposure,
      sourceDigest: 'b'.repeat(64),
    })),
  };
  const definition = {
    configuration,
    cells: [
      { seed: 1, attempt: 1 },
      { seed: 2, attempt: 1 },
    ],
    minimumClusters: 2,
    metrics: [
      {
        metricId: metric.metricId,
        metricVersion: metric.metricVersion,
        unit: metric.unit,
        minimumExposure: 1,
        meanTolerance: 0,
        quantileTolerance: 0,
      },
    ],
  };
  const plan = createCalibrationPlan(definition, observed);
  expect(await verifyCalibration(plan, observed, runs)).toMatchObject({
    verified: true,
    withinTolerance: true,
    officialQualified: false,
  });
  expect(await verifyCalibration(plan, observed, [...runs].reverse())).toEqual(
    await verifyCalibration(plan, observed, runs),
  );
  expect(await verifyCalibration(plan, observed, [first])).toMatchObject({ verified: false });
  expect(await verifyCalibration(plan, observed, [first, first])).toMatchObject({
    verified: false,
  });
  const changed = { ...observed, rows: observed.rows.map((r) => ({ ...r, value: r.value + 1 })) };
  expect(await verifyCalibration(plan, changed, runs)).toMatchObject({ verified: false });
  expect(
    await verifyCalibration(createCalibrationPlan(definition, changed), changed, runs),
  ).toMatchObject({ verified: true, withinTolerance: false });
  expect(() =>
    createCalibrationPlan(definition, {
      ...observed,
      rows: observed.rows.map((row) => ({ ...row, exposure: 0 })),
    }),
  ).toThrow('exposure');
  expect(() =>
    createCalibrationPlan(definition, {
      ...observed,
      rows: observed.rows.map((row) => ({ ...row, unit: 'incompatible' })),
    }),
  ).toThrow('metric');
  expect(() => createCalibrationPlan({ ...definition, minimumClusters: 3 }, observed)).toThrow(
    'clusters',
  );
}, 60_000);
