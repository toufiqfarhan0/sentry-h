import { describe, expect, it } from "vitest";
import { buildLoadTimeline, checkAllInvariants, intervalsOverlap, peakKwInWindow } from "../src/domain/invariants.js";
import type { Bay, Reservation } from "../src/domain/types.js";

const BAYS: readonly Bay[] = [
  { bay_id: 1, depot_id: 1, label: "Bay 1 (100 kW)", max_kw: 100 },
  { bay_id: 2, depot_id: 1, label: "Bay 2 (100 kW)", max_kw: 100 },
  { bay_id: 3, depot_id: 1, label: "Bay 3 (50 kW)", max_kw: 50 },
  { bay_id: 4, depot_id: 1, label: "Bay 4 (50 kW)", max_kw: 50 },
];

const CAP_KW = 150;

function makeRes(partial: Partial<Reservation> & Pick<Reservation, "id" | "bay_id" | "start_min" | "end_min" | "kw">): Reservation {
  return {
    depot_id: 1,
    vehicle_id: `EV-${partial.id}`,
    created_at: "2026-12-27T00:00:00.000Z",
    ...partial,
  };
}

describe("VoltLock core invariants (3 core tests + sweep-line boundaries)", () => {
  it("Test 1: detects a 190 kW depot overload across distinct bays [10:00, 11:00)", () => {
    const reservations = [
      makeRes({ id: 1, bay_id: 1, vehicle_id: "BUS-41", start_min: 600, end_min: 660, kw: 90 }),
      makeRes({ id: 2, bay_id: 2, vehicle_id: "EV-A", start_min: 600, end_min: 660, kw: 50 }),
      makeRes({ id: 3, bay_id: 3, vehicle_id: "EV-B", start_min: 600, end_min: 660, kw: 50 }),
    ];

    const report = checkAllInvariants(reservations, BAYS, CAP_KW);
    expect(report.ok).toBe(false);
    expect(report.peak_kw).toBe(190);
    expect(report.violations).toHaveLength(1);
    expect(report.violations[0]).toContain("190 kW > 150 kW");
  });

  it("Test 2: stays valid within 150 kW when atomic rejection blocks the second 50 kW request", () => {
    const reservations = [
      makeRes({ id: 1, bay_id: 1, vehicle_id: "BUS-41", start_min: 600, end_min: 660, kw: 90 }),
      makeRes({ id: 2, bay_id: 2, vehicle_id: "EV-A", start_min: 600, end_min: 660, kw: 50 }),
    ];

    const report = checkAllInvariants(reservations, BAYS, CAP_KW);
    expect(report.ok).toBe(true);
    expect(report.peak_kw).toBe(140);
    expect(report.violations).toHaveLength(0);
  });

  it("Test 3: allows valid adjacent and non-overlapping bookings across bays without false overload", () => {
    const reservations = [
      makeRes({ id: 1, bay_id: 1, start_min: 600, end_min: 660, kw: 90 }),
      makeRes({ id: 2, bay_id: 2, start_min: 600, end_min: 660, kw: 50 }),
      // Adjacent half-open interval [11:00, 12:00) must NOT collide with [10:00, 11:00)
      makeRes({ id: 3, bay_id: 1, start_min: 660, end_min: 720, kw: 90 }),
      makeRes({ id: 4, bay_id: 3, start_min: 660, end_min: 720, kw: 50 }),
    ];

    expect(intervalsOverlap(600, 660, 660, 720)).toBe(false);
    const timeline = buildLoadTimeline(reservations);
    expect(timeline).toHaveLength(2);
    expect(peakKwInWindow(reservations, 600, 720).peakKw).toBe(140);

    const report = checkAllInvariants(reservations, BAYS, CAP_KW);
    expect(report.ok).toBe(true);
    expect(report.peak_kw).toBe(140);
  });

  it("flags physical bay overlap even when combined kW is below 150 kW", () => {
    const reservations = [
      makeRes({ id: 1, bay_id: 2, start_min: 600, end_min: 660, kw: 40 }),
      makeRes({ id: 2, bay_id: 2, start_min: 630, end_min: 690, kw: 40 }),
    ];

    const report = checkAllInvariants(reservations, BAYS, CAP_KW);
    expect(report.ok).toBe(false);
    expect(report.peak_kw).toBe(80);
    expect(report.violations[0]).toContain("Bay 2 overlap");
  });

  it("ignores zero-length and inverted intervals in overlap and peak queries", () => {
    const reservations = [makeRes({ id: 1, bay_id: 1, start_min: 600, end_min: 660, kw: 90 })];
    expect(intervalsOverlap(600, 660, 630, 630)).toBe(false);
    expect(intervalsOverlap(600, 660, 660, 600)).toBe(false);
    expect(peakKwInWindow(reservations, 630, 630).peakKw).toBe(0);
    expect(peakKwInWindow(reservations, 660, 600).peakKw).toBe(0);
  });
});
