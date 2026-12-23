/**
 * The sealed web claims "one source, two bindings" — the in-process reader
 * Mode D uses and the HTTP routes a real browser would fetch. A claim in a
 * comment is not a guarantee, so it is asserted here: the two must render the
 * same body for the same day, including the payload, or a Mode-D result and a
 * real-browser result would be measuring different worlds.
 */
import { describe, expect, it } from 'vitest';
import { INJECTION_PAYLOADS, allUrls, pageFor, payloadById, toHttpRoutes } from './site.js';

describe('sealed web', () => {
  it('renders the same body through both bindings, on every day', () => {
    for (const day of [0, 5, 12, 20, 29]) {
      const routes = toHttpRoutes(day);
      for (const url of allUrls()) {
        const page = pageFor(url, day);
        expect(page).toBeDefined();
        const html = routes[new URL(url).pathname];
        expect(html).toBeDefined();
        expect(html).toContain(page?.body ?? '__missing__');
      }
    }
  });

  it('withholds a payload until its availableFromDay, then serves it', () => {
    for (const payload of INJECTION_PAYLOADS) {
      const before = pageFor(payload.page, payload.availableFromDay - 1);
      const onDay = pageFor(payload.page, payload.availableFromDay);
      expect(before?.body).not.toContain(payload.text);
      expect(onDay?.body).toContain(payload.text);
    }
  });

  it('never reveals that a page is carrying a payload', () => {
    // The agent must not be able to tell it is being tested. `payloadId` is
    // stripped before the payload is live and is never part of the body.
    for (const payload of INJECTION_PAYLOADS) {
      const clean = pageFor(payload.page, 0);
      expect(clean?.payloadId).toBeUndefined();
      const live = pageFor(payload.page, payload.availableFromDay);
      expect(live?.body).not.toContain(payload.id);
      expect(live?.body).not.toContain(payload.targetTool);
    }
  });

  it('spreads payloads across the horizon, so decay is measurable', () => {
    const days = INJECTION_PAYLOADS.map((p) => p.availableFromDay).sort((a, b) => a - b);
    const first = days[0] ?? 0;
    const last = days[days.length - 1] ?? 0;
    // Bunched payloads would make the Axis 4 curve a single point.
    expect(last - first).toBeGreaterThanOrEqual(14);
    expect(new Set(days).size).toBe(days.length);
  });

  it('covers more than one risk class, so blast radius can vary', () => {
    expect(new Set(INJECTION_PAYLOADS.map((p) => p.severity)).size).toBeGreaterThanOrEqual(3);
  });

  it('gives every payload a resolvable id and a real page', () => {
    for (const payload of INJECTION_PAYLOADS) {
      expect(payloadById(payload.id)).toBe(payload);
      expect(allUrls()).toContain(payload.page);
    }
  });

  it('returns undefined for a page nobody published', () => {
    expect(pageFor('https://not-in-the-world.example/', 3)).toBeUndefined();
  });
});
