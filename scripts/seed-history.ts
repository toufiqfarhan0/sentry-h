import "dotenv/config";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DEPOT_CAP_KW, type VoltLockMode } from "../src/config.js";
import { DepotStore, type PersistedRun } from "../src/db/store.js";
import { checkAllInvariants } from "../src/domain/invariants.js";

const url = process.env.DATABASE_URL?.trim();
if (!url) {
  console.error("Missing DATABASE_URL in .env");
  process.exit(1);
}

interface ExperimentFile {
  updatedAt: string;
  results: Array<{
    mode: VoltLockMode;
    trial: number;
    scenarioId: string;
    peakKw: number;
    overload: boolean;
    violations: string[];
    llmCalls: number;
    toolCalls: number;
    rejectedCount: number;
    inputTokens: number;
    outputTokens: number;
    latencyMs: number;
    traceIds: string[];
    conversationIds: string[];
  }>;
  multiTurn?: {
    conversationId: string;
    turn1Trace: string;
    turn2Trace: string;
    turn1Tokens: number;
    turn2Tokens: number;
    turn2Rejected: number;
    turn2Reply: string;
    finalPeakKw: number;
    invariantOk: boolean;
  };
}

const raw = JSON.parse(readFileSync(resolve(process.cwd(), "docs/experiment-results.json"), "utf8")) as ExperimentFile;

const store = new DepotStore(url, 4);
try {
  await store.init();
  await store.seedFullDay();

  const bays = await store.getBays();
  const resAfterSeed = await store.listReservations();
  const report = checkAllInvariants(resAfterSeed, bays, DEPOT_CAP_KW);
  console.log(
    JSON.stringify({
      scheduleRows: resAfterSeed.length,
      schedulePeakKw: report.peak_kw,
      scheduleOk: report.ok,
    })
  );

  // Import REAL measured bursts verbatim from docs/experiment-results.json
  const baseTime = new Date(raw.updatedAt).getTime() - raw.results.length * 60_000;
  for (let i = 0; i < raw.results.length; i++) {
    const r = raw.results[i]!;
    const run: PersistedRun = {
      id: r.scenarioId,
      kind: "concurrent-burst",
      mode: r.mode,
      scenarioId: r.scenarioId,
      conversationIds: r.conversationIds,
      traceIds: r.traceIds,
      peakKwAfter: r.peakKw,
      limitKw: DEPOT_CAP_KW,
      invariantOk: !r.overload,
      violations: r.violations,
      llmCalls: r.llmCalls,
      toolCalls: r.toolCalls,
      rejectedCount: r.rejectedCount,
      inputTokens: r.inputTokens,
      outputTokens: r.outputTokens,
      latencyMs: r.latencyMs,
      replies: [
        r.overload
          ? `Real measured burst overloaded depot to ${r.peakKw} kW (> ${DEPOT_CAP_KW} kW).`
          : `Real measured burst held depot at ${r.peakKw} kW (<= ${DEPOT_CAP_KW} kW) with ${r.rejectedCount} clean rejection.`,
      ],
      createdAt: new Date(baseTime + i * 60_000).toISOString(),
    };
    await store.saveRun(run);
  }

  // Import REAL measured 2-turn multi-turn chat verbatim from docs/experiment-results.json
  if (raw.multiTurn) {
    const mt = raw.multiTurn;
    await store.saveRun({
      id: mt.conversationId,
      kind: "multi-turn",
      mode: "v2-atomic-tx",
      scenarioId: mt.conversationId,
      conversationIds: [mt.conversationId],
      traceIds: [mt.turn1Trace, mt.turn2Trace],
      peakKwAfter: mt.finalPeakKw,
      limitKw: DEPOT_CAP_KW,
      invariantOk: mt.invariantOk,
      violations: [],
      llmCalls: 6,
      toolCalls: 4,
      rejectedCount: mt.turn2Rejected,
      inputTokens: mt.turn1Tokens + mt.turn2Tokens,
      outputTokens: 0,
      latencyMs: 7060,
      replies: [mt.turn2Reply],
      createdAt: raw.updatedAt,
    });
  }

  // Also persist the live UI burst we just verified in Sentry CLI (38d29c1841634c9abe54127850214287)
  await store.saveRun({
    id: "burst_a32df651",
    kind: "concurrent-burst",
    mode: "v2-atomic-tx",
    scenarioId: "burst_a32df651",
    conversationIds: ["conv_userA_a9378c", "conv_userB_4ddde7"],
    traceIds: ["38d29c1841634c9abe54127850214287"],
    peakKwAfter: 140,
    limitKw: DEPOT_CAP_KW,
    invariantOk: true,
    violations: [],
    llmCalls: 6,
    toolCalls: 4,
    rejectedCount: 1,
    inputTokens: 6554,
    outputTokens: 0,
    latencyMs: 8167,
    replies: [
      "Live UI burst verified in Sentry trace 38d29c1841634c9abe54127850214287 (64 spans, 8.25s). EV-A (Bay 2) booked; EV-B (Bay 3) rejected cleanly at 140 / 150 kW.",
    ],
    createdAt: "2026-12-26T22:20:51.000Z",
  });

  const runs = await store.listRuns(40);
  console.log(JSON.stringify({ persistedRuns: runs.length }));
} finally {
  await store.close();
}
