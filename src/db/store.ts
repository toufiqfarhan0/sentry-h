import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { DEPOT_CAP_KW, DEPOT_ID, LOCK_TIMEOUT_MS, STATEMENT_TIMEOUT_MS, type VoltLockMode } from "../config.js";
import { intervalsOverlap, peakKwInWindow } from "../domain/invariants.js";
import type { Bay, Reservation, ReserveOutcome } from "../domain/types.js";

const { Pool } = pg;

function mapReservation(row: Record<string, unknown>): Reservation {
  return {
    id: Number(row.id),
    depot_id: Number(row.depot_id),
    bay_id: Number(row.bay_id),
    vehicle_id: String(row.vehicle_id),
    start_min: Number(row.start_min),
    end_min: Number(row.end_min),
    kw: Number(row.kw),
    created_at: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

export interface ReserveParams {
  readonly bay_id: number;
  readonly vehicle_id: string;
  readonly start_min: number;
  readonly end_min: number;
  readonly kw: number;
}

export class DepotStore {
  private readonly pool: pg.Pool;

  constructor(databaseUrl: string, poolMax = 4) {
    this.pool = new Pool({
      connectionString: databaseUrl,
      max: Math.max(2, poolMax),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    });
    this.pool.on("error", (err) => {
      console.error("pg pool idle client error:", err.message);
    });
  }

  async init(): Promise<void> {
    const relativeSchemaPath = fileURLToPath(new URL("../../src/db/schema.sql", import.meta.url));
    const schemaPath = existsSync(relativeSchemaPath)
      ? relativeSchemaPath
      : resolve(process.cwd(), "src/db/schema.sql");
    const sql = readFileSync(schemaPath, "utf8");
    const client = await this.pool.connect();
    try {
      await client.query(sql);
    } finally {
      client.release();
    }
  }

  async warmup(minConnections = 2): Promise<void> {
    const clients = await Promise.all(Array.from({ length: minConnections }, () => this.pool.connect()));
    try {
      await Promise.all(clients.map((c) => c.query("SELECT 1")));
    } finally {
      for (const c of clients) c.release();
    }
  }

  async getBays(): Promise<readonly Bay[]> {
    const res = await this.pool.query(
      "SELECT bay_id, depot_id, label, max_kw FROM bays WHERE depot_id = $1::bigint ORDER BY bay_id",
      [DEPOT_ID]
    );
    return res.rows.map((r) => ({
      bay_id: Number(r.bay_id),
      depot_id: Number(r.depot_id),
      label: String(r.label),
      max_kw: Number(r.max_kw),
    }));
  }

  async listReservations(): Promise<readonly Reservation[]> {
    const res = await this.pool.query(
      `SELECT id, depot_id, bay_id, vehicle_id, start_min, end_min, kw, created_at
       FROM reservations
       WHERE depot_id = $1::bigint
       ORDER BY start_min, bay_id, id`,
      [DEPOT_ID]
    );
    return res.rows.map(mapReservation);
  }

  async seedRace90(): Promise<void> {
    const client = await this.pool.connect();
    let releaseErr: Error | undefined;
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('lock_timeout', $1, true)", [`${LOCK_TIMEOUT_MS}ms`]);
      await client.query("SELECT set_config('statement_timeout', $1, true)", [`${STATEMENT_TIMEOUT_MS}ms`]);
      await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [DEPOT_ID]);
      await client.query("DELETE FROM reservations WHERE depot_id = $1::bigint", [DEPOT_ID]);
      await client.query(
        `INSERT INTO reservations (depot_id, bay_id, vehicle_id, start_min, end_min, kw)
         VALUES ($1::bigint, 1, 'BUS-41', 600, 660, 90)`,
        [DEPOT_ID]
      );
      await client.query("COMMIT");
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch (rbErr) {
        releaseErr = rbErr instanceof Error ? rbErr : new Error(String(rbErr));
      }
      throw err;
    } finally {
      client.release(releaseErr);
    }
  }

  async checkDepotLoad(startMin: number, endMin: number): Promise<{
    peak_kw: number;
    limit_kw: number;
    headroom_kw: number;
    reservations: readonly Reservation[];
  }> {
    const reservations = await this.listReservations();
    const { peakKw } = peakKwInWindow(reservations, startMin, endMin);
    return {
      peak_kw: peakKw,
      limit_kw: DEPOT_CAP_KW,
      headroom_kw: Math.max(0, DEPOT_CAP_KW - peakKw),
      reservations,
    };
  }

  async reserveCharger(params: ReserveParams, mode: VoltLockMode): Promise<ReserveOutcome> {
    const bays = await this.getBays();
    const bay = bays.find((b) => b.bay_id === params.bay_id);
    if (!Number.isInteger(params.start_min) || !Number.isInteger(params.end_min) || !Number.isInteger(params.kw)) {
      return {
        ok: false,
        outcome: "rejected_invalid_input",
        message: "start_min, end_min, and kw must be integers",
        peak_kw: 0,
        limit_kw: DEPOT_CAP_KW,
        conflicting_ids: [],
      };
    }
    if (
      params.start_min < 0 ||
      params.end_min > 1440 ||
      params.end_min <= params.start_min ||
      params.start_min % 5 !== 0 ||
      params.end_min % 5 !== 0 ||
      params.kw <= 0
    ) {
      return {
        ok: false,
        outcome: "rejected_invalid_input",
        message: "interval must satisfy 0 <= start_min < end_min <= 1440 on 5-minute ticks and kw > 0",
        peak_kw: 0,
        limit_kw: DEPOT_CAP_KW,
        conflicting_ids: [],
      };
    }
    if (!bay) {
      return {
        ok: false,
        outcome: "rejected_bay_not_found",
        message: `Bay ${params.bay_id} does not exist`,
        peak_kw: 0,
        limit_kw: DEPOT_CAP_KW,
        conflicting_ids: [],
      };
    }
    if (params.kw > bay.max_kw) {
      return {
        ok: false,
        outcome: "rejected_bay_cap_exceeded",
        message: `${params.kw} kW exceeds Bay ${bay.bay_id} limit (${bay.max_kw} kW)`,
        peak_kw: 0,
        limit_kw: DEPOT_CAP_KW,
        conflicting_ids: [],
      };
    }

    if (mode !== "v2-atomic-tx") {
      // Deliberately unsafe controlled-experiment path: separate autocommit SELECT -> check -> INSERT
      // over real Postgres socket I/O with NO lock and NO fake sleep().
      return this.reserveUnlocked(params);
    }

    return this.reserveAtomic(params);
  }

  private async evaluateAndInsert(
    query: (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>,
    params: ReserveParams
  ): Promise<ReserveOutcome> {
    const existingRes = await query(
      `SELECT id, depot_id, bay_id, vehicle_id, start_min, end_min, kw, created_at
       FROM reservations
       WHERE depot_id = $1::bigint`,
      [DEPOT_ID]
    );
    const existing = existingRes.rows.map(mapReservation);

    const bayConflicts = existing.filter(
      (r) => r.bay_id === params.bay_id && intervalsOverlap(r.start_min, r.end_min, params.start_min, params.end_min)
    );
    const { peakKw, conflictingIds } = peakKwInWindow(existing, params.start_min, params.end_min);

    if (bayConflicts.length > 0) {
      return {
        ok: false,
        outcome: "rejected_bay_occupied",
        message: `Bay ${params.bay_id} is already occupied during [${params.start_min}, ${params.end_min})`,
        peak_kw: peakKw,
        limit_kw: DEPOT_CAP_KW,
        conflicting_ids: bayConflicts.map((r) => r.id),
      };
    }

    if (peakKw + params.kw > DEPOT_CAP_KW) {
      return {
        ok: false,
        outcome: "rejected_capacity_exceeded",
        message: `Booking would reach ${peakKw + params.kw} kW, exceeding the ${DEPOT_CAP_KW} kW depot breaker limit`,
        peak_kw: peakKw,
        limit_kw: DEPOT_CAP_KW,
        conflicting_ids: conflictingIds,
      };
    }

    const inserted = await query(
      `INSERT INTO reservations (depot_id, bay_id, vehicle_id, start_min, end_min, kw)
       VALUES ($1::bigint, $2, $3, $4, $5, $6)
       RETURNING id, depot_id, bay_id, vehicle_id, start_min, end_min, kw, created_at`,
      [DEPOT_ID, params.bay_id, params.vehicle_id, params.start_min, params.end_min, params.kw]
    );
    return {
      ok: true,
      outcome: "booked",
      reservation: mapReservation(inserted.rows[0]!),
      peak_kw_after: peakKw + params.kw,
      limit_kw: DEPOT_CAP_KW,
    };
  }

  private async reserveUnlocked(params: ReserveParams): Promise<ReserveOutcome> {
    return this.evaluateAndInsert((t, v) => this.pool.query(t, v), params);
  }

  private async reserveAtomic(params: ReserveParams): Promise<ReserveOutcome> {
    const client = await this.pool.connect();
    let releaseErr: Error | undefined;
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('lock_timeout', $1, true)", [`${LOCK_TIMEOUT_MS}ms`]);
      await client.query("SELECT set_config('statement_timeout', $1, true)", [`${STATEMENT_TIMEOUT_MS}ms`]);
      await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [DEPOT_ID]);
      const outcome = await this.evaluateAndInsert((t, v) => client.query(t, v), params);
      if (outcome.ok) {
        await client.query("COMMIT");
      } else {
        await client.query("ROLLBACK");
      }
      return outcome;
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch (rbErr) {
        releaseErr = rbErr instanceof Error ? rbErr : new Error(String(rbErr));
      }
      throw err;
    } finally {
      client.release(releaseErr);
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
