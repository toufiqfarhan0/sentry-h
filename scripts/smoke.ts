import { randomBytes } from "node:crypto";
import { getConfig } from "../src/config.js";
import { runDispatchAgent } from "../src/agent.js";
import { DepotStore } from "../src/db/store.js";
import { Sentry } from "../src/instrument.js";

const cfg = getConfig();

if (!cfg.GROQ_API_KEY) {
  console.error("Missing GROQ_API_KEY in .env");
  process.exit(1);
}
if (!cfg.SENTRY_DSN) {
  console.error("Missing SENTRY_DSN in .env — Step 1 requires sending one real trace to Sentry.");
  process.exit(1);
}

const hasDb = cfg.DATABASE_URL.trim().length > 0;
let store: DepotStore | undefined;

if (hasDb) {
  store = new DepotStore(cfg.DATABASE_URL, 4);
  await store.init();
  await store.warmup(2);
  await store.seedRace90();
}

const conversationId = `conv_smoke_${randomBytes(4).toString("hex")}`;

console.log(`Running Step 1 smoke trace | model=${cfg.GROQ_MODEL} | db=${hasDb ? "neon/pg" : "stub (no DATABASE_URL)"} | env=${cfg.SENTRY_ENVIRONMENT}`);

try {
  const result = await runDispatchAgent({
    groqApiKey: cfg.GROQ_API_KEY,
    model: cfg.GROQ_MODEL,
    mode: "baseline",
    conversationId,
    scenarioId: "step1-smoke",
    userPrompt:
      "Check the depot load from 10:00 (600) to 11:00 (660), then reserve bay 2 for EV-A at 50 kW from 600 to 660.",
    store,
    dryRunReadOnly: !hasDb,
  });

  console.log(JSON.stringify(result, null, 2));
} finally {
  if (store) await store.close();
  await Sentry.flush(10_000);
}
