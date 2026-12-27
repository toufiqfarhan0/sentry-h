import express from "express";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import type { ChatCompletionMessageParam } from "groq-sdk/resources/chat/completions.js";
import { z } from "zod";
import { runDispatchAgent, type AgentRunResult } from "./agent.js";
import { DEPOT_CAP_KW, VOLTLOCK_MODES, getConfig, type VoltLockMode } from "./config.js";
import { DepotStore, type PersistedRun } from "./db/store.js";
import { checkAllInvariants } from "./domain/invariants.js";
import { Sentry } from "./instrument.js";

const cfg = getConfig();
const app = express();
app.disable("x-powered-by");
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});
app.use((req, res, next) => {
  const host = (req.headers.host ?? "").toLowerCase();
  const isVercel = Boolean(process.env.VERCEL);
  const allowedHosts = new Set([`127.0.0.1:${cfg.PORT}`, `localhost:${cfg.PORT}`]);
  if (process.env.VERCEL_URL) allowedHosts.add(process.env.VERCEL_URL.toLowerCase());
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    allowedHosts.add(process.env.VERCEL_PROJECT_PRODUCTION_URL.toLowerCase());
  }
  const hostAllowed =
    !host || allowedHosts.has(host) || (isVercel && (host.endsWith(".vercel.app") || host === process.env.VERCEL_URL?.toLowerCase()));
  if (!hostAllowed) {
    res.status(403).json({ error: "Forbidden host" });
    return;
  }
  if (req.method === "POST" && req.headers.origin) {
    try {
      const originHost = new URL(req.headers.origin).host.toLowerCase();
      if (originHost !== host && !allowedHosts.has(originHost)) {
        res.status(403).json({ error: "Forbidden origin" });
        return;
      }
    } catch {
      res.status(403).json({ error: "Forbidden origin" });
      return;
    }
  }
  next();
});
app.use(express.json({ limit: "64kb" }));

// Explicitly no favicon per project requirement — return 204 so browsers never log 404.
app.get("/favicon.ico", (_req, res) => {
  res.status(204).end();
});

const publicDir = resolve(process.cwd(), "public");
app.get("/", (_req, res) => {
  res.sendFile(resolve(publicDir, "landing.html"));
});
app.get("/app", (_req, res) => {
  res.sendFile(resolve(publicDir, "index.html"));
});
app.get("/pitch", (_req, res) => {
  res.sendFile(resolve(publicDir, "pitch.html"));
});
app.use(express.static(publicDir, { index: false }));

const hasDb = cfg.DATABASE_URL.trim().length > 0;
const store = hasDb ? new DepotStore(cfg.DATABASE_URL, 4) : undefined;
const recentRuns: PersistedRun[] = [];
const conversationHistories = new Map<string, ChatCompletionMessageParam[]>();
const sseClients = new Set<express.Response>();

let readyPromise: Promise<void> | null = null;
function ensureReady(): Promise<void> {
  if (!store) return Promise.resolve();
  if (!readyPromise) {
    readyPromise = (async () => {
      await store.init();
      await store.warmup(2);
      const existing = await store.listReservations();
      if (existing.length === 0) {
        await store.seedRace90();
      }
      const persisted = await store.listRuns(40);
      recentRuns.length = 0;
      recentRuns.push(...persisted);
    })().catch((err) => {
      readyPromise = null;
      throw err;
    });
  }
  return readyPromise;
}

if (!process.env.VERCEL) {
  await ensureReady();
}

const DEFAULT_BAYS = [
  { bay_id: 1, depot_id: 1, label: "Bay 1 (100 kW)", max_kw: 100 },
  { bay_id: 2, depot_id: 1, label: "Bay 2 (100 kW)", max_kw: 100 },
  { bay_id: 3, depot_id: 1, label: "Bay 3 (50 kW)", max_kw: 50 },
  { bay_id: 4, depot_id: 1, label: "Bay 4 (50 kW)", max_kw: 50 },
] as const;

interface RunSummary {
  readonly id: string;
  readonly kind: "single" | "concurrent-burst" | "multi-turn";
  readonly mode: VoltLockMode;
  readonly scenarioId: string;
  readonly conversationIds: readonly string[];
  readonly traceIds: readonly (string | null)[];
  readonly peakKwAfter: number;
  readonly limitKw: number;
  readonly invariantOk: boolean;
  readonly violations: readonly string[];
  readonly llmCalls: number;
  readonly toolCalls: number;
  readonly rejectedCount: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly latencyMs: number;
  readonly replies: readonly string[];
  readonly createdAt: string;
}

const MAX_CONVERSATIONS = 50;
const MAX_HISTORY_MESSAGES = 12;
const MAX_SSE_CLIENTS = 20;

function broadcastState(state: Awaited<ReturnType<typeof getState>>): void {
  if (sseClients.size === 0) return;
  const payload = `event: state\ndata: ${JSON.stringify(state)}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(payload);
    } catch {
      sseClients.delete(client);
    }
  }
}

function setBoundedHistory(conversationId: string, messages: ChatCompletionMessageParam[]): void {
  if (!conversationHistories.has(conversationId) && conversationHistories.size >= MAX_CONVERSATIONS) {
    const oldestKey = conversationHistories.keys().next().value;
    if (oldestKey !== undefined) conversationHistories.delete(oldestKey);
  }
  conversationHistories.set(conversationId, messages.slice(-MAX_HISTORY_MESSAGES));
}

async function pushRun(summary: PersistedRun): Promise<void> {
  recentRuns.unshift(summary);
  if (recentRuns.length > 40) recentRuns.length = 40;
  if (store) {
    try {
      await store.saveRun(summary);
    } catch (err) {
      Sentry.captureException(err);
    }
  }
}

async function getState() {
  await ensureReady();
  const bays = store ? await store.getBays() : DEFAULT_BAYS;
  const reservations = store ? await store.listReservations() : [];
  if (store && process.env.VERCEL) {
    const latestRuns = await store.listRuns(40);
    recentRuns.length = 0;
    recentRuns.push(...latestRuns);
  }
  const report = checkAllInvariants(reservations, bays, DEPOT_CAP_KW);
  return {
    dbConnected: Boolean(store),
    groqConfigured: cfg.GROQ_API_KEY.trim().length > 0,
    sentryConfigured: cfg.SENTRY_DSN.trim().length > 0,
    model: cfg.GROQ_MODEL,
    capKw: DEPOT_CAP_KW,
    bays,
    reservations,
    report,
    recentRuns,
  };
}

app.get("/api/health", async (_req, res) => {
  res.json({
    ok: true,
    dbConnected: Boolean(store),
    groqConfigured: cfg.GROQ_API_KEY.trim().length > 0,
    sentryConfigured: cfg.SENTRY_DSN.trim().length > 0,
    model: cfg.GROQ_MODEL,
  });
});

app.get("/api/state", async (_req, res) => {
  try {
    res.json(await getState());
  } catch (err) {
    Sentry.captureException(err);
    res.status(500).json({ error: err instanceof Error ? err.message : "Failed to load state" });
  }
});

app.get("/api/events", async (req, res) => {
  if (sseClients.size >= MAX_SSE_CLIENTS) {
    res.status(503).json({ error: "Too many live stream clients connected." });
    return;
  }
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();
  sseClients.add(res);

  try {
    const initial = await getState();
    res.write(`retry: 3000\nevent: state\ndata: ${JSON.stringify(initial)}\n\n`);
  } catch (err) {
    Sentry.captureException(err);
  }

  if (process.env.VERCEL) {
    const closeTimer = setTimeout(() => {
      sseClients.delete(res);
      try {
        res.end();
      } catch {
        // ignore closed socket
      }
    }, 15_000);
    req.on("close", () => {
      clearTimeout(closeTimer);
      sseClients.delete(res);
    });
    return;
  }

  const heartbeat = setInterval(() => {
    try {
      res.write(": ping\n\n");
    } catch {
      clearInterval(heartbeat);
      sseClients.delete(res);
    }
  }, 25_000);

  req.on("close", () => {
    clearInterval(heartbeat);
    sseClients.delete(res);
  });
});

app.post("/api/seed", async (_req, res) => {
  if (!store) {
    res.status(503).json({ error: "DATABASE_URL is not configured." });
    return;
  }
  try {
    await store.seedRace90();
    const state = await getState();
    broadcastState(state);
    res.json(state);
  } catch (err) {
    Sentry.captureException(err);
    res.status(500).json({ error: err instanceof Error ? err.message : "Failed to seed depot" });
  }
});

app.post("/api/seed-day", async (_req, res) => {
  if (!store) {
    res.status(503).json({ error: "DATABASE_URL is not configured." });
    return;
  }
  try {
    await store.seedFullDay();
    const state = await getState();
    broadcastState(state);
    res.json(state);
  } catch (err) {
    Sentry.captureException(err);
    res.status(500).json({ error: err instanceof Error ? err.message : "Failed to load full-day schedule" });
  }
});

const DispatchBodySchema = z.object({
  mode: z.enum(VOLTLOCK_MODES).default("v2-atomic-tx"),
  prompt: z.string().trim().min(1).max(1000),
  conversationId: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/).optional(),
});

app.post("/api/dispatch", async (req, res) => {
  const parsed = DispatchBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten() });
    return;
  }
  if (!cfg.GROQ_API_KEY) {
    res.status(503).json({ error: "GROQ_API_KEY is not configured." });
    return;
  }

  const { mode, prompt } = parsed.data;
  const conversationId = parsed.data.conversationId ?? `conv_${randomBytes(4).toString("hex")}`;
  const scenarioId = `scn_${randomBytes(4).toString("hex")}`;
  const history = conversationHistories.get(conversationId) ?? [];

  try {
    const result = await runDispatchAgent({
      groqApiKey: cfg.GROQ_API_KEY,
      model: cfg.GROQ_MODEL,
      mode,
      conversationId,
      scenarioId,
      userPrompt: prompt,
      history,
      store,
      dryRunReadOnly: !store,
    });

    const latestHistory = conversationHistories.get(conversationId) ?? [];
    setBoundedHistory(conversationId, [
      ...latestHistory,
      { role: "user", content: prompt },
      { role: "assistant", content: result.finalReply },
    ]);

    const state = await getState();
    const summary: RunSummary = {
      id: scenarioId,
      kind: history.length > 0 ? "multi-turn" : "single",
      mode,
      scenarioId,
      conversationIds: [conversationId],
      traceIds: [result.traceId],
      peakKwAfter: state.report.peak_kw,
      limitKw: DEPOT_CAP_KW,
      invariantOk: state.report.ok,
      violations: state.report.violations,
      llmCalls: result.llmCalls,
      toolCalls: result.toolCalls,
      rejectedCount: result.rejectedCount,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      latencyMs: result.latencyMs,
      replies: [result.finalReply],
      createdAt: new Date().toISOString(),
    };
    await pushRun(summary);
    broadcastState(state);
    if (process.env.VERCEL) await Sentry.flush(2000);

    res.json({ run: summary, state });
  } catch (err) {
    Sentry.captureException(err);
    if (process.env.VERCEL) await Sentry.flush(2000);
    res.status(500).json({ error: err instanceof Error ? err.message : "Dispatch failed" });
  }
});

const BurstBodySchema = z.object({
  mode: z.enum(VOLTLOCK_MODES).default("baseline"),
  resetSeed: z.boolean().default(true),
});

app.post("/api/burst", async (req, res) => {
  const parsed = BurstBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request body" });
    return;
  }
  if (!store) {
    res.status(503).json({ error: "DATABASE_URL is required for the 2-user concurrent burst." });
    return;
  }
  if (!cfg.GROQ_API_KEY) {
    res.status(503).json({ error: "GROQ_API_KEY is not configured." });
    return;
  }

  const { mode, resetSeed } = parsed.data;
  const scenarioId = `burst_${randomBytes(4).toString("hex")}`;
  const convA = `conv_userA_${randomBytes(3).toString("hex")}`;
  const convB = `conv_userB_${randomBytes(3).toString("hex")}`;
  const started = Date.now();

  try {
    if (resetSeed) {
      await store.seedRace90();
    }
    await store.warmup(2);

    const [resA, resB]: [AgentRunResult, AgentRunResult] = await Promise.all([
      runDispatchAgent({
        groqApiKey: cfg.GROQ_API_KEY,
        model: cfg.GROQ_MODEL,
        mode,
        conversationId: convA,
        scenarioId,
        userPrompt: "Reserve bay 2 for EV-A at 50 kW from 10:00 (600) to 11:00 (660). Check load first if helpful, then reserve.",
        store,
      }),
      runDispatchAgent({
        groqApiKey: cfg.GROQ_API_KEY,
        model: cfg.GROQ_MODEL,
        mode,
        conversationId: convB,
        scenarioId,
        userPrompt: "Reserve bay 3 for EV-B at 50 kW from 10:00 (600) to 11:00 (660). Check load first if helpful, then reserve.",
        store,
      }),
    ]);

    const state = await getState();
    const summary: RunSummary = {
      id: scenarioId,
      kind: "concurrent-burst",
      mode,
      scenarioId,
      conversationIds: [convA, convB],
      traceIds: [resA.traceId, resB.traceId],
      peakKwAfter: state.report.peak_kw,
      limitKw: DEPOT_CAP_KW,
      invariantOk: state.report.ok,
      violations: state.report.violations,
      llmCalls: resA.llmCalls + resB.llmCalls,
      toolCalls: resA.toolCalls + resB.toolCalls,
      rejectedCount: resA.rejectedCount + resB.rejectedCount,
      inputTokens: resA.inputTokens + resB.inputTokens,
      outputTokens: resA.outputTokens + resB.outputTokens,
      latencyMs: Date.now() - started,
      replies: [resA.finalReply, resB.finalReply],
      createdAt: new Date().toISOString(),
    };
    await pushRun(summary);
    broadcastState(state);
    if (process.env.VERCEL) await Sentry.flush(2000);

    res.json({ run: summary, state });
  } catch (err) {
    Sentry.captureException(err);
    if (process.env.VERCEL) await Sentry.flush(2000);
    res.status(500).json({ error: err instanceof Error ? err.message : "Concurrent burst failed" });
  }
});

app.use("/api", (_req, res) => {
  res.status(404).json({ error: "API route not found" });
});

// Return 404 for unknown routes or missing static assets instead of serving landing HTML as 200.
app.use((_req, res) => {
  res.status(404).send("Not found");
});

app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  Sentry.captureException(err);
  const status = typeof err === "object" && err !== null && "status" in err ? Number((err as { status: number }).status) : 500;
  res.status(status >= 400 && status < 600 ? status : 500).json({ error: status === 413 ? "Request body too large" : status === 400 ? "Malformed JSON body" : "Internal server error" });
});

if (!process.env.VERCEL) {
  const server = app.listen(cfg.PORT, "127.0.0.1", () => {
    console.log(
      `VoltLock listening on http://127.0.0.1:${cfg.PORT} | db=${store ? "postgres" : "not-configured"} | model=${cfg.GROQ_MODEL}`
    );
  });

  let shuttingDown = false;
  async function shutdown(): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const client of sseClients) {
      try {
        client.end();
      } catch {
        // ignore closed socket
      }
    }
    sseClients.clear();
    await new Promise<void>((res) => server.close(() => res()));
    if (store) await store.close();
    await Sentry.flush(5000);
    process.exit(0);
  }

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

export default app;
