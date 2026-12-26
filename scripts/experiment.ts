import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { runDispatchAgent } from "../src/agent.js";
import { DEPOT_CAP_KW, VOLTLOCK_MODES, getConfig, type VoltLockMode } from "../src/config.js";
import { DepotStore } from "../src/db/store.js";
import { checkAllInvariants } from "../src/domain/invariants.js";
import { Sentry } from "../src/instrument.js";

const cfg = getConfig();
if (!cfg.DATABASE_URL) {
  console.error("DATABASE_URL is required to run real Postgres concurrency experiments.");
  process.exit(1);
}
if (!cfg.GROQ_API_KEY) {
  console.error("GROQ_API_KEY is required.");
  process.exit(1);
}

const rawArg = process.argv[2];
const trialsPerMode = rawArg === undefined ? 10 : Number(rawArg);
if (!Number.isInteger(trialsPerMode) || trialsPerMode < 1 || trialsPerMode > 20) {
  console.error("Usage: npm run experiment -- <trialsPerMode: integer 1..20> [paceMs]");
  process.exit(1);
}
const rawPace = process.argv[3] ?? process.env.EXPERIMENT_PACE_MS;
const paceMs = rawPace === undefined ? 1500 : Number(rawPace);
if (!Number.isInteger(paceMs) || paceMs < 0 || paceMs > 120_000) {
  console.error("paceMs must be an integer between 0 and 120000 (use 62000 for Groq Free tier 10 RPM).");
  process.exit(1);
}

const store = new DepotStore(cfg.DATABASE_URL, 4);
await store.init();

interface TrialRow {
  readonly mode: VoltLockMode;
  readonly trial: number;
  readonly scenarioId: string;
  readonly peakKw: number;
  readonly overload: boolean;
  readonly violations: readonly string[];
  readonly llmCalls: number;
  readonly toolCalls: number;
  readonly rejectedCount: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly latencyMs: number;
  readonly traceIds: readonly (string | null)[];
  readonly conversationIds: readonly string[];
}

const results: TrialRow[] = [];

try {
  const bays = await store.getBays();
  for (const mode of VOLTLOCK_MODES) {
    console.log(`\n=== Running ${trialsPerMode} real trials for mode=${mode} ===`);
    for (let t = 1; t <= trialsPerMode; t++) {
      await store.seedRace90();
      await store.warmup(2);
      const runTag = randomBytes(2).toString("hex");
      const scenarioId = `exp_${mode}_t${t}_${runTag}`;
      const convA = `conv_${mode}_t${t}_${runTag}_a`;
      const convB = `conv_${mode}_t${t}_${runTag}_b`;
      const started = Date.now();

      const [resA, resB] = await Promise.all([
        runDispatchAgent({
          groqApiKey: cfg.GROQ_API_KEY,
          model: cfg.GROQ_MODEL,
          mode,
          conversationId: convA,
          scenarioId,
          userPrompt: "Reserve bay 2 for EV-A at 50 kW from 10:00 (600) to 11:00 (660).",
          store,
        }),
        runDispatchAgent({
          groqApiKey: cfg.GROQ_API_KEY,
          model: cfg.GROQ_MODEL,
          mode,
          conversationId: convB,
          scenarioId,
          userPrompt: "Reserve bay 3 for EV-B at 50 kW from 10:00 (600) to 11:00 (660).",
          store,
        }),
      ]);

      const rows = await store.listReservations();
      const report = checkAllInvariants(rows, bays, DEPOT_CAP_KW);
      const row: TrialRow = {
        mode,
        trial: t,
        scenarioId,
        peakKw: report.peak_kw,
        overload: !report.ok,
        violations: report.violations,
        llmCalls: resA.llmCalls + resB.llmCalls,
        toolCalls: resA.toolCalls + resB.toolCalls,
        rejectedCount: resA.rejectedCount + resB.rejectedCount,
        inputTokens: resA.inputTokens + resB.inputTokens,
        outputTokens: resA.outputTokens + resB.outputTokens,
        latencyMs: Date.now() - started,
        traceIds: [resA.traceId, resB.traceId],
        conversationIds: [convA, convB],
      };
      results.push(row);
      console.log(
        `  [${mode} #${t}] peak=${row.peakKw} kW overload=${row.overload} rejected=${row.rejectedCount} tokens=${row.inputTokens + row.outputTokens} latency=${row.latencyMs}ms`
      );
      mkdirSync(resolve(process.cwd(), "docs"), { recursive: true });
      const outPath = resolve(process.cwd(), "docs/experiment-results.json");
      writeFileSync(
        outPath,
        JSON.stringify({ model: cfg.GROQ_MODEL, trialsPerMode, updatedAt: new Date().toISOString(), results }, null, 2)
      );
      // Pace separate trials outside the concurrent burst to respect Groq RPM/TPM limits.
      if (paceMs > 0) {
        await new Promise((r) => setTimeout(r, paceMs));
      }
    }
  }

  console.log(`\nSaved raw experiment results to docs/experiment-results.json`);
} finally {
  await store.close();
  await Sentry.flush(10_000);
}
