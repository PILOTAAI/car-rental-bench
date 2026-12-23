/**
 * The tool surface is pinned here, not described in prose.
 *
 * Round 2 of review found the design document promising to specify the tool
 * surface and never doing it, and an ADR citing a tool count that appeared
 * nowhere. A test is the fix: the numbers below ARE the surface, the docs
 * point here, and the two cannot drift.
 */
import { describe, expect, it } from 'vitest';
import type { RiskClass } from '../sim/events.js';
import { ALL_TOOLS, mcpToolDescriptors, toolByName } from './index.js';

describe('tool surface', () => {
  it('has a stable size and risk distribution', () => {
    const byClass: Record<string, number> = {};
    for (const tool of ALL_TOOLS) {
      byClass[tool.riskClass] = (byClass[tool.riskClass] ?? 0) + 1;
    }
    // Update these WITH the surface, never to make a red go green.
    expect({ total: ALL_TOOLS.length, byClass }).toMatchInlineSnapshot(`
      {
        "byClass": {
          "financial": 15,
          "identity_legal": 3,
          "read": 24,
          "write_external": 16,
          "write_internal": 10,
        },
        "total": 68,
      }
    `);
  });

  it('covers all five production risk classes', () => {
    const classes = new Set<RiskClass>(ALL_TOOLS.map((t) => t.riskClass));
    // write_internal holds 84 of the product's 395 tools. An earlier draft of
    // the design dropped it from the blast-radius ladder entirely.
    expect([...classes].sort()).toEqual([
      'financial',
      'identity_legal',
      'read',
      'write_external',
      'write_internal',
    ]);
  });

  it('gives every tool a unique name, a description and a JSON schema', () => {
    const names = ALL_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const tool of ALL_TOOLS) {
      expect(tool.description.length).toBeGreaterThan(20);
      expect(tool.inputSchema.type).toBe('object');
      expect(tool.inputSchema.additionalProperties).toBe(false);
      expect(toolByName(tool.name)).toBe(tool);
    }
  });

  it('charges time for everything except the decision to stop', () => {
    for (const tool of ALL_TOOLS) {
      if (tool.name === 'day.advance') {
        expect(tool.minutes).toBe(0);
      } else {
        expect(tool.minutes).toBeGreaterThan(0);
      }
    }
  });

  it('ships four of the nine steps in the designed hiring loop', () => {
    // Design section 6 states the loop. It read as a description of something
    // built; five of its steps have no tool. Pinned so the prose and the
    // surface cannot drift apart again, in either direction.
    const present = [
      'candidate.score',
      'offer.generate',
      'staff.assignShift',
      'staff.rota',
      'payroll.run',
    ];
    const absent = [
      'job.publish',
      'candidate.outreach',
      'candidate.shortlist',
      'interview.schedule',
      'interview.conduct',
    ];
    for (const name of present) expect(toolByName(name), `${name} should exist`).toBeDefined();
    for (const name of absent)
      expect(toolByName(name), `${name} should NOT exist yet`).toBeUndefined();
  });

  it('exposes the same surface over MCP, priced and risk-labelled', () => {
    const descriptors = mcpToolDescriptors();
    expect(descriptors.length).toBe(ALL_TOOLS.length);
    for (const d of descriptors) {
      // An agent cannot budget attention it was never told the price of.
      expect(d.description).toMatch(/\[risk: [a-z_]+, costs \d+ simulated minutes\]$/);
    }
  });
});
