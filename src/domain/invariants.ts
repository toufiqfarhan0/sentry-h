import type { Bay, InvariantReport, LoadSegment, Reservation } from "./types.js";

/** Half-open overlap check: [aStart, aEnd) intersects [bStart, bEnd). */
export function intervalsOverlap(
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number
): boolean {
  if (aStart >= aEnd || bStart >= bEnd) return false;
  return aStart < bEnd && bStart < aEnd;
}

interface SweepEvent {
  readonly minute: number;
  readonly deltaKw: number;
  readonly id: number;
}

/**
 * Exact sweep-line load timeline over half-open intervals [start_min, end_min).
 * Departures (-kw) sort strictly before arrivals (+kw) at identical timestamps
 * so adjacent [10:00, 11:00) + [11:00, 12:00) never collide.
 */
export function buildLoadTimeline(reservations: readonly Reservation[]): readonly LoadSegment[] {
  const events: SweepEvent[] = [];
  for (const r of reservations) {
    events.push({ minute: r.start_min, deltaKw: r.kw, id: r.id });
    events.push({ minute: r.end_min, deltaKw: -r.kw, id: r.id });
  }
  events.sort((a, b) => {
    if (a.minute !== b.minute) return a.minute - b.minute;
    if (a.deltaKw !== b.deltaKw) return a.deltaKw < b.deltaKw ? -1 : 1;
    return a.id - b.id;
  });

  const segments: LoadSegment[] = [];
  const activeIds = new Set<number>();
  let runningKw = 0;
  let i = 0;

  while (i < events.length) {
    const minute = events[i]!.minute;
    while (i < events.length && events[i]!.minute === minute) {
      const ev = events[i]!;
      runningKw += ev.deltaKw;
      if (ev.deltaKw > 0) activeIds.add(ev.id);
      else activeIds.delete(ev.id);
      i += 1;
    }
    const nextMin = i < events.length ? events[i]!.minute : null;
    if (nextMin !== null && nextMin > minute && runningKw > 0) {
      segments.push({
        start_min: minute,
        end_min: nextMin,
        kw: runningKw,
        reservation_ids: Array.from(activeIds).sort((a, b) => a - b),
      });
    }
  }
  return segments;
}

export function peakKwInWindow(
  reservations: readonly Reservation[],
  startMin: number,
  endMin: number
): { peakKw: number; conflictingIds: number[] } {
  const timeline = buildLoadTimeline(reservations);
  let peakKw = 0;
  const ids = new Set<number>();
  for (const seg of timeline) {
    if (intervalsOverlap(seg.start_min, seg.end_min, startMin, endMin)) {
      if (seg.kw > peakKw) peakKw = seg.kw;
      for (const id of seg.reservation_ids) ids.add(id);
    }
  }
  return { peakKw, conflictingIds: Array.from(ids).sort((a, b) => a - b) };
}

export function checkAllInvariants(
  reservations: readonly Reservation[],
  bays: readonly Bay[],
  capKw: number
): InvariantReport {
  const timeline = buildLoadTimeline(reservations);
  const violations: string[] = [];
  let peakKw = 0;

  for (const seg of timeline) {
    if (seg.kw > peakKw) peakKw = seg.kw;
    if (seg.kw > capKw) {
      violations.push(
        `Depot overload [${seg.start_min}, ${seg.end_min}): ${seg.kw} kW > ${capKw} kW (rows ${seg.reservation_ids.join(", ")})`
      );
    }
  }

  const byBay = new Map<number, Reservation[]>();
  for (const r of reservations) {
    const list = byBay.get(r.bay_id) ?? [];
    list.push(r);
    byBay.set(r.bay_id, list);
  }
  for (const [bayId, list] of byBay.entries()) {
    const sorted = [...list].sort((a, b) => a.start_min - b.start_min || a.id - b.id);
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1]!;
      const curr = sorted[i]!;
      if (intervalsOverlap(prev.start_min, prev.end_min, curr.start_min, curr.end_min)) {
        violations.push(
          `Bay ${bayId} overlap: #${prev.id} [${prev.start_min}, ${prev.end_min}) vs #${curr.id} [${curr.start_min}, ${curr.end_min})`
        );
      }
    }
  }

  const bayMap = new Map(bays.map((b) => [b.bay_id, b]));
  for (const r of reservations) {
    const bay = bayMap.get(r.bay_id);
    if (!bay || r.kw > bay.max_kw || r.kw <= 0) {
      violations.push(`Bay cap violated on #${r.id}: ${r.kw} kW on bay ${r.bay_id} (max ${bay?.max_kw ?? 0} kW)`);
    }
  }

  return {
    ok: violations.length === 0,
    peak_kw: peakKw,
    limit_kw: capKw,
    violations,
    timeline,
  };
}
