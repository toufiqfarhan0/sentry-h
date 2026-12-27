import { describe, expect, it, vi } from "vitest";
import type { Bay, Reservation } from "../src/domain/types.js";

const mockSpanCalls: Array<{
  op?: string;
  name?: string;
  status?: { code: number; message?: string };
  attributes: Record<string, unknown>;
}> = [];

vi.mock("../src/instrument.js", () => ({
  Sentry: {
    withIsolationScope: async (fn: () => Promise<unknown>) => fn(),
    setConversationId: vi.fn(),
    setTag: vi.fn(),
    startSpan: async (opts: { op?: string; name?: string; attributes?: Record<string, unknown> }, fn: (span: unknown) => Promise<unknown>) => {
      const record = {
        op: opts.op,
        name: opts.name,
        status: undefined as { code: number; message?: string } | undefined,
        attributes: { ...(opts.attributes ?? {}) },
      };
      mockSpanCalls.push(record);
      const span = {
        spanContext: () => ({ traceId: "0123456789abcdef0123456789abcdef" }),
        setStatus: (s: { code: number; message?: string }) => {
          record.status = s;
        },
        setAttribute: (k: string, v: unknown) => {
          record.attributes[k] = v;
        },
      };
      return fn(span);
    },
  },
}));

const mockCreate = vi.fn();
vi.mock("groq-sdk", () => {
  class MockGroq {
    chat = {
      completions: {
        create: mockCreate,
      },
    };
  }
  return { default: MockGroq, Groq: MockGroq };
});

import { runDispatchAgent } from "../src/agent.js";
import { DepotStore, FULL_DAY_SCHEDULE } from "../src/db/store.js";
import { checkAllInvariants } from "../src/domain/invariants.js";

const BAYS: Bay[] = [
  { bay_id: 1, depot_id: 1, label: "Bay 1 (100 kW)", max_kw: 100 },
  { bay_id: 2, depot_id: 1, label: "Bay 2 (100 kW)", max_kw: 100 },
  { bay_id: 3, depot_id: 1, label: "Bay 3 (50 kW)", max_kw: 50 },
  { bay_id: 4, depot_id: 1, label: "Bay 4 (50 kW)", max_kw: 50 },
];

const SEEDED_140: Reservation[] = [
  { id: 1, depot_id: 1, bay_id: 1, vehicle_id: "BUS-41", start_min: 600, end_min: 660, kw: 90, created_at: "2026-12-27T00:00:00Z" },
  { id: 2, depot_id: 1, bay_id: 2, vehicle_id: "EV-A", start_min: 600, end_min: 660, kw: 50, created_at: "2026-12-27T00:00:00Z" },
];

describe("DepotStore validation & atomic transaction SQL contract", () => {
  it("rejects non-5-minute tick intervals and bay cap violations before locking", async () => {
    const store = new DepotStore("postgresql://unused:unused@127.0.0.1:5432/unused", 2);
    vi.spyOn(store, "getBays").mockResolvedValue(BAYS);

    const badTick = await store.reserveCharger(
      { bay_id: 2, vehicle_id: "EV-X", start_min: 602, end_min: 660, kw: 50 },
      "v2-atomic-tx"
    );
    expect(badTick.ok).toBe(false);
    expect(badTick.outcome).toBe("rejected_invalid_input");

    const overBay = await store.reserveCharger(
      { bay_id: 3, vehicle_id: "EV-BIG", start_min: 600, end_min: 660, kw: 80 },
      "v2-atomic-tx"
    );
    expect(overBay.ok).toBe(false);
    expect(overBay.outcome).toBe("rejected_bay_cap_exceeded");

    const missingBay = await store.reserveCharger(
      { bay_id: 9, vehicle_id: "EV-NOPE", start_min: 600, end_min: 660, kw: 50 },
      "v2-atomic-tx"
    );
    expect(missingBay.ok).toBe(false);
    expect(missingBay.outcome).toBe("rejected_bay_not_found");
    await store.close();
  });

  it("acquires pg_advisory_xact_lock and rolls back cleanly on capacity exceeded", async () => {
    const store = new DepotStore("postgresql://unused:unused@127.0.0.1:5432/unused", 2);
    vi.spyOn(store, "getBays").mockResolvedValue(BAYS);

    const executed: string[] = [];
    const release = vi.fn();
    const fakeClient = {
      query: vi.fn(async (sql: string) => {
        executed.push(sql.trim().split(/\s+/).slice(0, 2).join(" "));
        if (sql.includes("FROM reservations")) {
          return { rows: SEEDED_140 };
        }
        return { rows: [] };
      }),
      release,
    };

    const poolRef = (store as unknown as { pool: { connect: () => Promise<typeof fakeClient> } }).pool;
    vi.spyOn(poolRef, "connect").mockResolvedValue(fakeClient);

    const outcome = await store.reserveCharger(
      { bay_id: 3, vehicle_id: "EV-B", start_min: 600, end_min: 660, kw: 50 },
      "v2-atomic-tx"
    );

    expect(outcome.ok).toBe(false);
    expect(outcome.outcome).toBe("rejected_capacity_exceeded");
    expect(executed.some((s) => s.startsWith("BEGIN"))).toBe(true);
    expect(executed.some((s) => s.includes("pg_advisory_xact_lock"))).toBe(true);
    expect(executed.some((s) => s.startsWith("ROLLBACK"))).toBe(true);
    expect(executed.some((s) => s.startsWith("COMMIT"))).toBe(false);
    expect(release).toHaveBeenCalledTimes(1);
    await store.close();
  });

  it("keeps FULL_DAY_SCHEDULE strictly within 150 kW and preserves the 90 kW race window", () => {
    const rows: Reservation[] = FULL_DAY_SCHEDULE.map((item, i) => ({
      id: i + 1,
      depot_id: 1,
      ...item,
      created_at: "2026-12-27T00:00:00Z",
    }));
    const report = checkAllInvariants(rows, BAYS, 150);
    expect(report.ok).toBe(true);
    expect(report.peak_kw).toBeLessThanOrEqual(150);
    const raceWindow = rows.filter((r) => r.start_min < 660 && r.end_min > 600);
    expect(raceWindow).toHaveLength(1);
    expect(raceWindow[0]?.kw).toBe(90);
    expect(raceWindow[0]?.vehicle_id).toBe("BUS-41");
  });
});

describe("runDispatchAgent Sentry span-status contract", () => {
  it("keeps span status OK (code 1) for expected domain rejections", async () => {
    mockSpanCalls.length = 0;
    mockCreate
      .mockResolvedValueOnce({
        usage: { prompt_tokens: 100, completion_tokens: 20 },
        choices: [
          {
            message: {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: "call_1",
                  type: "function",
                  function: {
                    name: "reserve_charger",
                    arguments: JSON.stringify({ bay_id: 3, vehicle_id: "EV-B", start_min: 600, end_min: 660, kw: 50 }),
                  },
                },
              ],
            },
          },
        ],
      })
      .mockResolvedValueOnce({
        usage: { prompt_tokens: 120, completion_tokens: 15 },
        choices: [{ message: { role: "assistant", content: "Rejected: 190 kW exceeds 150 kW." } }],
      });

    const fakeStore = {
      reserveCharger: vi.fn(async () => ({
        ok: false as const,
        outcome: "rejected_capacity_exceeded" as const,
        message: "Would hit 190 kW",
        peak_kw: 140,
        limit_kw: 150,
        conflicting_ids: [1, 2],
      })),
    } as unknown as DepotStore;

    const result = await runDispatchAgent({
      groqApiKey: "test-key",
      model: "qwen/qwen3.8-27b",
      mode: "v2-atomic-tx",
      conversationId: "conv_test_ok",
      userPrompt: "Book bay 3",
      store: fakeStore,
    });

    expect(result.rejectedCount).toBe(1);
    const toolSpan = mockSpanCalls.find((s) => s.op === "gen_ai.execute_tool");
    expect(toolSpan?.status).toEqual({ code: 1, message: "ok" });
    expect(toolSpan?.attributes["voltlock.outcome"]).toBe("rejected_capacity_exceeded");
    expect(toolSpan?.attributes["voltlock.rejection_reason"]).toBe("rejected_capacity_exceeded");
    expect(toolSpan?.attributes["voltlock.peak_kw"]).toBe(140);
  });

  it("marks span status ERROR (code 2) for unexpected tool exceptions", async () => {
    mockSpanCalls.length = 0;
    mockCreate
      .mockResolvedValueOnce({
        usage: { prompt_tokens: 100, completion_tokens: 20 },
        choices: [
          {
            message: {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: "call_err",
                  type: "function",
                  function: {
                    name: "reserve_charger",
                    arguments: JSON.stringify({ bay_id: 3, vehicle_id: "EV-B", start_min: 600, end_min: 660, kw: 50 }),
                  },
                },
              ],
            },
          },
        ],
      })
      .mockResolvedValueOnce({
        usage: { prompt_tokens: 120, completion_tokens: 15 },
        choices: [{ message: { role: "assistant", content: "Database error occurred." } }],
      });

    const fakeStore = {
      reserveCharger: vi.fn(async () => {
        throw new Error("connection terminated");
      }),
    } as unknown as DepotStore;

    await runDispatchAgent({
      groqApiKey: "test-key",
      model: "qwen/qwen3.8-27b",
      mode: "v2-atomic-tx",
      conversationId: "conv_test_err",
      userPrompt: "Book bay 3",
      store: fakeStore,
    });

    const toolSpan = mockSpanCalls.find((s) => s.op === "gen_ai.execute_tool");
    expect(toolSpan?.status).toEqual({ code: 2, message: "internal_error" });
    expect(toolSpan?.attributes["error.type"]).toBe("Error");
  });
});
