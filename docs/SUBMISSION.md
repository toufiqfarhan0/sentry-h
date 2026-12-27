---
title: "VoltLock: Why Green Logs Missed a 190 kW EV Depot Race (And How Sentry Agent Tracing Exposed It)"
published: false
description: "Tracing concurrent 50 kW EV fast-charger bookings with @sentry/node v11, Groq qwen/qwen3.8-27b, and Neon Postgres — proving why parallel_tool_calls: false still fails and how pg_advisory_xact_lock shows up in the waterfall."
tags: devchallenge, sentrychallenge
cover_image: https://raw.githubusercontent.com/toufiqfarhan0/sentry-h/main/docs/screenshots/voltlock-landing.png
---

*This is a submission for the [Sentry Agent Tracing Challenge](https://dev.to/challenges/sentry-2026-12-02)*

## What I Built

**VoltLock** is an open-source, controlled concurrency experiment for an **EV fast-charging depot dispatcher** built with TypeScript, Node.js 22, Express 5, Neon PostgreSQL, Groq's open-weight **`qwen/qwen3.8-27b`** model, and **`@sentry/node` `11.29.0`**.

Picture a commercial EV fast-charging depot with **four bays** behind **one 150 kW main breaker**:
- **Bay 1:** up to 100 kW
- **Bay 2:** up to 100 kW
- **Bay 3:** up to 50 kW
- **Bay 4:** up to 50 kW

That is **300 kW of installed charger hardware behind a single 150 kW limit** — the exact real-world topology managed by [OCPP 2.0.1 Smart Charging](https://openchargealliance.org/protocols/open-charge-point-protocol/) (`ChargingStationMaxProfile` and `GetCompositeSchedule`). Two vehicles can charge at the same time as long as their **combined power stays at or below 150 kW** across every overlapping half-open window `[start_min, end_min)` and no two vehicles share the same bay. A single-column `UNIQUE` constraint cannot express that rule.

Now put an AI agent (`VoltLockDispatchAgent`) in front of that depot with two tools:
- `check_depot_load(start_min, end_min)` — reads peak kW load, remaining headroom, and active reservations.
- `reserve_charger(bay_id, vehicle_id, start_min, end_min, kw)` — validates bay bounds and attempts to book a charger under one of three selectable execution modes.

### Who this is for
- Developers instrumenting Node.js / TypeScript AI agents with `@sentry/node` v11 and open-weight models.
- Engineers who want to see how **Time-of-Check to Time-of-Use (TOCTOU)** race conditions look across `http.server`, `gen_ai.invoke_agent`, `gen_ai.chat`, `gen_ai.execute_tool`, and PostgreSQL `db` spans in a single waterfall.
- Teams deploying pooled Postgres (Neon / PgBouncer) behind concurrent tool-calling agents.

### Honest disclosure up front
**VoltLock is a controlled experiment.** The `baseline` mode is **deliberately unlocked** (separate autocommit `SELECT` → check → `INSERT` queries over real Neon Postgres TLS socket I/O) so the race reproduces reliably and can be measured side by side against:
1. **`baseline` (`Unsafe`):** unlocked autocommit read-modify-write control.
2. **`v1-serial-control` (`Serial`):** sets `parallel_tool_calls: false` to test a common quick fix.
3. **`v2-atomic-tx` (`Locked`):** checks out one `pg.PoolClient` and runs `BEGIN` → parameterized `set_config` timeouts → `pg_advisory_xact_lock(1::bigint)` → load check → `INSERT`/`COMMIT` or `ROLLBACK`.

There are **zero fake `sleep()` calls**, **zero mock traces**, and **zero cherry-picked results**. Every executed trial is recorded verbatim in [`docs/experiment-results.json`](https://github.com/toufiqfarhan0/sentry-h/blob/main/docs/experiment-results.json) and persisted in Neon Postgres (`experiment_runs`).

### Frontend & real-time console features
- **`/`** — dark graphite landing page (`Host Grotesk` + `JetBrains Mono`) showing the real `v2-atomic-tx` advisory-lock waterfall, measured telemetry ledger, and verified production references.
- **`/app`** — real-time console powered by Server-Sent Events (`GET /api/events`) so every open tab syncs live when any seed, dispatch, or burst runs. Includes plain-English mode labels (`Unsafe` / `Serial` / `Locked`) with a live dynamic hint, an SVG load envelope chart, a valid 11-row full-day schedule (`08:00–14:00`, peaking at `145 / 150 kW` while keeping `[10:00, 11:00)` strictly at `BUS-41` 90 kW), copyable 32-char Sentry trace IDs, JSON export, and Neon-persisted run history.
- **`/pitch`** — 9-slide BlockFrame pitch deck (`Inter` + `Space Grotesk` + `JetBrains Mono`) walking through the problem, reveal, 7-step flow, Sentry surfaces, and real proof waterfall.

---

## Demo

{% youtube 4KSw8_GAnKU %}

All live tests were run end-to-end against Neon Postgres, Groq `qwen/qwen3.8-27b`, and Sentry Agent Tracing — watch the full demo video here: **https://youtu.be/4KSw8_GAnKU**

- **Live production app (Vercel — zero login required):** https://voltlock-sentry.vercel.app
  - Landing page: https://voltlock-sentry.vercel.app/
  - Live console: https://voltlock-sentry.vercel.app/app
  - 9-slide BlockFrame pitch deck: https://voltlock-sentry.vercel.app/pitch

### Direct Sentry proof links (`toufiqfarhanorg/voltlock-agent`)
- **Winner trace (`EV-B`, Bay 3, `240.59ms` lock → `COMMIT`, `3.28s`, `16` spans):** https://toufiqfarhanorg.sentry.io/explore/traces/trace/e401d29b4969481a887c7ab6dc34a29e/
- **Loser trace (`EV-A`, Bay 2, `528.62ms` lock wait → `ROLLBACK`, `status: ok`, `3.52s`, `15` spans):** https://toufiqfarhanorg.sentry.io/explore/traces/trace/86e43b1272de4ac0a3e55af35b213c1c/
- **Live concurrent burst (`POST /api/burst`, `8.25s`, `64` spans, 2 overlapping agents):** https://toufiqfarhanorg.sentry.io/explore/traces/trace/38d29c1841634c9abe54127850214287/
- **AI Agents Overview Dashboard (`dashboard/11229733`):** https://toufiqfarhanorg.sentry.io/dashboard/11229733/
- **Explore → Agents (`Conversations` tab with `conv_multiturn_46bf3d`):** https://toufiqfarhanorg.sentry.io/explore/agents/
- **Issues (`VOLTLOCK-AGENT-1`, historical Groq `429`):** https://toufiqfarhanorg.sentry.io/issues/7920537318/?project=4512670023155712

*(Sentry's free Developer plan is 1-user, so screenshots and verbatim span trees for every link above are embedded in **Traces and Screenshots** below.)*

### How judges can test it
No login is required on VoltLock:
1. Open https://voltlock-sentry.vercel.app/app — you will see `postgres=connected`, `groq=set`, `sentry=set`, the valid 11-row full-day schedule (`145 / 150 kW`), and the 8 real persisted experiment runs in `Session runs`.
2. Switch between **`Unsafe`**, **`Serial`**, and **`Locked`** in the top bar (the hint updates live).
3. Click **`Load full day`** or **`Reset 90 kW seed`** to test instant SSE updates across two open tabs.
4. Click **`Run 2-user burst`** (note: Groq's Free tier allows `10 RPM / 100 RPD`, so leave a minute between repeated bursts) to fire two real concurrent `50 kW` bookings against Neon Postgres and watch the SVG load envelope spike to `190 / 150 kW` in `Unsafe`/`Serial` or hold safely at `140 / 150 kW` in `Locked`.
5. Click any Trace ID chip in `Session runs` to copy the full 32-char Sentry trace ID, or click **`Export JSON`** to download the run records.

*(Note on Sentry UI access: Sentry's free Developer plan includes **1 user**, so judges cannot log into my Sentry org directly. Full high-resolution Sentry screenshots, verbatim span trees, and exact trace IDs are embedded below, and anyone can reproduce the traces locally in 2 minutes using `.env.example`.)*

---

## Code

**Public GitHub repository (MIT License):** https://github.com/toufiqfarhan0/sentry-h

Key files:
- `src/instrument.ts` — `@sentry/node` `11.29.0` init loaded first via `node --import ./dist/instrument.js`
- `src/config.ts` — Zod-validated env config & depot constants (`150 kW` cap, timeouts)
- `src/domain/invariants.ts` — exact half-open interval `[start_min, end_min)` sweep-line checker (departures `-kw` sorted strictly before arrivals `+kw`)
- `src/db/schema.sql` — `depots`, `bays`, `reservations`, and `experiment_runs` tables
- `src/db/store.ts` — unlocked autocommit path (`baseline`/`v1-serial-control`), `pg_advisory_xact_lock(1::bigint)` transaction path (`v2-atomic-tx`), `FULL_DAY_SCHEDULE`, and run persistence
- `src/agent.ts` — single `VoltLockDispatchAgent` loop with `check_depot_load` and `reserve_charger` (`safeParse` validation, `code: 1` domain rejections)
- `src/server.ts` — Express 5 API, real-time SSE (`GET /api/events`), static routes (`/`, `/app`, `/pitch`), `204` on `/favicon.ico`, Vercel serverless compatibility
- `scripts/smoke.ts`, `scripts/db-check.ts`, `scripts/experiment.ts`, `scripts/seed-history.ts` — reproducible verification scripts
- `tests/voltlock.test.ts` & `tests/store-and-agent.test.ts` — **10/10 offline unit tests passing** (invariants, bay caps, advisory-lock rollback SQL contract, full-day schedule invariant, span status `ok` vs `internal_error`)

### Local reproduction
```bash
git clone https://github.com/toufiqfarhan0/sentry-h.git
cd sentry-h
npm install
cp .env.example .env
# Fill SENTRY_DSN, GROQ_API_KEY, and DATABASE_URL (Neon pooled string)

npm run typecheck && npm run build && npm test   # 0 errors, 10/10 passing
npm run db:check                                  # 10-trial DB proof (0 LLM calls)
npm run smoke                                     # 1 real Groq + Sentry smoke trace
npm run experiment -- 2 62000                     # 2 bursts/mode paced for Groq Free tier
npm start                                         # http://127.0.0.1:4040
```

---

## How I Traced My Agent with Sentry

I used **`@sentry/node` `11.29.0`** initialized *before* any app module via `node --import ./dist/instrument.js dist/server.js` (and imported first in `api/index.js` on Vercel serverless, calling `await Sentry.flush(2000)` before returning so spans never get dropped on Lambda freeze).

```ts
// src/instrument.ts
import "dotenv/config";
import * as Sentry from "@sentry/node";

const dsn = process.env.SENTRY_DSN?.trim() || undefined;
if (dsn) {
  Sentry.init({
    dsn,
    environment: process.env.SENTRY_ENVIRONMENT?.trim() || "baseline",
    release: process.env.SENTRY_RELEASE?.trim() || "voltlock@1.0.0",
    tracesSampleRate: 1.0,
    dataCollection: {
      genAI: { inputs: true, outputs: true },
    },
  });
}
```

### What Sentry captured automatically vs. manually
1. **Automatic (`@sentry/node` v11):**
   - `groqIntegration` automatically wraps every `groq.chat.completions.create()` call in a `gen_ai.chat` span (model `qwen/qwen3.8-27b`, prompts, completions, `reasoning_effort: "none"`, token counts, and estimated cost) ending strictly before any tool span executes.
   - `pg` instrumentation records every nested database query (`BEGIN`, `set_config`, `pg_advisory_xact_lock($1::bigint)`, `SELECT`, `INSERT`, `COMMIT`, `ROLLBACK`).
   - Express 5 instrumentation wraps HTTP routes (`POST /api/burst`, `POST /api/dispatch`).
2. **Manual agent & tool instrumentation (`src/agent.ts`):**
   - `gen_ai.invoke_agent` sets `gen_ai.operation.name`, `gen_ai.agent.name`, `gen_ai.request.model`, `gen_ai.conversation.id`, **`gen_ai.input.messages`**, and **`gen_ai.output.messages`** (per Sentry's [Node.js manual-instrumentation docs](https://docs.sentry.io/platforms/javascript/guides/node/agent-tracing/manual-instrumentation/)), plus `voltlock.mode`, `voltlock.llm_calls`, `voltlock.tool_calls`, `voltlock.rejected_count`, and `voltlock.latency_ms`. (I intentionally kept `voltlock.*` rollup counts rather than duplicating `gen_ai.usage.*` on the parent span so Sentry never double-counts tokens!)
   - `gen_ai.execute_tool` sets `gen_ai.operation.name`, `gen_ai.tool.name`, `gen_ai.tool.type: "function"`, `gen_ai.tool.call.id`, `gen_ai.tool.call.arguments`, and `gen_ai.tool.call.result`.
   - Every run executes inside **`Sentry.withIsolationScope`** with **`Sentry.setConversationId(opts.conversationId)`**, ensuring concurrent users in `Promise.all` never bleed conversation IDs or tags into each other.
3. **Critical telemetry design — domain rejections stay `ok` (`code: 1`):**
   When `v2-atomic-tx` correctly refuses a booking that would exceed `150 kW`, **that refusal is working safety logic, not a crash**. Marking it `internal_error` would inflate Sentry's `Tool Errors` chart and make the fixed implementation look worse than the broken baseline! Instead:
   - Expected rejections (`rejected_capacity_exceeded`, `rejected_bay_occupied`, `rejected_invalid_input`, `rejected_bay_cap_exceeded`, `rejected_bay_not_found`) set `toolSpan.setStatus({ code: 1, message: "ok" })` plus `voltlock.outcome`, `voltlock.rejection_reason`, and `voltlock.peak_kw`.
   - Only genuine unexpected exceptions set `code: 2` (`internal_error`) and `error.type`.

### Where every signal showed up in Sentry (`toufiqfarhanorg/voltlock-agent`)
- **Dashboards → AI Agents (`dashboard/11229733`):** Overview, Models (`qwen/qwen3.8-27b`), Tools (`reserve_charger`, `check_depot_load`), latency, tokens, and estimated cost.
- **Explore → Agents (`/explore/agents/`):** Aggregated runs, error rates, and the **`Conversations`** tab replaying full multi-turn chats.
- **Explore → Traces (AI Spans waterfall):** Nested `http.server` → `gen_ai.invoke_agent` → `gen_ai.chat` → `gen_ai.execute_tool` → `pg` `db` spans with exact millisecond lock waits.
- **Issues (`/issues/7920537318/`):** Real HTTP `429` error capture (`VOLTLOCK-AGENT-1`).

---

## What the Traces Showed

### 1. How the agent performs (latency, tokens, cost)

#### Direct 10-trial Neon Postgres DB-layer proof (`npm run db:check`, zero LLM calls)
Seed: `BUS-41` (`90 kW`, Bay 1, `[10:00, 11:00)`). Two concurrent `50 kW` calls (`EV-A` Bay 2 + `EV-B` Bay 3):

```json
{"mode":"baseline","trials":10,"overloads":10,"valid":0,"rejections":0,"peaks":[190,190,190,190,190,190,190,190,190,190]}
{"mode":"v2-atomic-tx","trials":10,"overloads":0,"valid":10,"rejections":10,"peaks":[140,140,140,140,140,140,140,140,140,140]}
{"validBookingTest":true,"outcome":"booked","peakAfter":140}
```

#### Full-stack LLM + Neon + Sentry concurrent bursts (`docs/experiment-results.json`)
Two concurrent-user bursts per mode against Neon Postgres + Groq `qwen/qwen3.8-27b` (`reasoning_effort: "none"`) + `@sentry/node` `11.29.0` (paced `62s` apart outside `Promise.all` to respect Groq Free-tier `10 RPM / 100 RPD`):

| Mode | Trials | Overloads (`> 150 kW`) | Valid (`<= 150 kW`) | Rejections | Avg Input + Output Tokens | Avg Latency | Exact Trace Pairs |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **`baseline`** (`Unsafe`) | 2 | **2 / 2** (`190 kW`) | 0 / 2 | 0 | `3,426 + 348 = 3,774` | `1,938 ms` (`1,834` / `2,042`) | `30b6e6bf175c4a8fa3a7289e49049dd6` / `b33463a3a13f449c8420c36f3f79d43d`<br>`cfbb36eaeca340e2bcc95da3680386d7` / `a440428708474457a975efeff7fc8bb2` |
| **`v1-serial-control`** (`Serial`) | 2 | **2 / 2** (`190 kW`) | 0 / 2 | 0 | `3,426 + 348 = 3,774` | `1,880 ms` (`1,928` / `1,832`) | `d762051a3e3c45af8c626e2413cf63e8` / `7d6e1d6fe00d48db9a39d7898da7f609`<br>`e2392f9d00e448dbbeb3e6c1b8a4593c` / `48a0e531e8b84dba821efd8b4b41901c` |
| **`v2-atomic-tx`** (`Locked`) | 2 | **0 / 2** (`140 kW`) | **2 / 2** | **2** (`1`/burst) | `3,388 + 480 = 3,868` | `3,672 ms` (`3,760` / `3,583`) | `86e43b1272de4ac0a3e55af35b213c1c` / `e401d29b4969481a887c7ab6dc34a29e`<br>`1df378f64a1343678677b9824f6afb16` / `37b94fe6c38c4f05b138cf2a239954ae` |

#### Cost of safety (measured directly from the traces)
- **Latency delta (`v2-atomic-tx` vs. `baseline`):** **`+1,734 ms` (`+1.73s`)** average — driven by the `pg_advisory_xact_lock` wait, extra Postgres round trips inside the transaction over TLS (~`240 ms` per query to Neon `us-east-2`), and the model's honest refusal turn.
- **Token delta (`v2-atomic-tx` vs. `baseline`):** **`+94` tokens (`+2.5%`)** average — the refused agent writes a slightly longer, helpful explanation instead of a terse confirmation.

#### Live Sentry UI aggregates (`toufiqfarhanorg/voltlock-agent`)
- **Initial experiment snapshot (captured in screenshots below, 24H):** **`16` agent runs**, **`36` LLM calls** (`qwen/qwen3.8-27b`), **`34,931` total tokens**, **`$0.0257` estimated cost**, **`20` tool calls** (`reserve_charger`: `17` calls, **`0%` errors**, avg `1.10s`, P95 `2.24s`; `check_depot_load`: `3` calls, **`0%` errors**, avg `161.40ms`, P95 `242.64ms`).
- **After running additional live UI bursts (including `burst_a32df651`):** live Sentry UI climbed to **`48` LLM calls / `48,047` tokens** (24H AI Agents Overview) and **`20` runs / `28` tool calls / `$0.036`** (14D Explore → Agents).

#### Live distributed burst (`burst_a32df651` — trace `38d29c1841634c9abe54127850214287`)
Triggered directly from the `/app` UI in `v2-atomic-tx` mode:
- Root: `http.server POST /api/burst`, duration **`8.25s`**, **`64` spans**, **`0` issues**.
- Both concurrent `gen_ai.invoke_agent VoltLockDispatchAgent` spans overlapped simultaneously inside the same parent trace (`3.53s` and `4.27s`).
- Conversations: `conv_userA_a9378c` (**`3,217` tokens**) + `conv_userB_4ddde7` (**`3,337` tokens**) = **`6,554` tokens** exact total.
- Postgres result: `BUS-41` (`90 kW`, Bay 1) + `EV-A` (`50 kW`, Bay 2) = **`140 / 150 kW`** (`EV-B` rejected cleanly).

---

### 2. What went wrong

With `BUS-41` pre-seeded at `90 kW` on Bay 1 (`[10:00, 11:00)`), two users fired `50 kW` requests at the exact same instant (`EV-A` Bay 2 + `EV-B` Bay 3):
1. Both agents called `reserve_charger` and ran separate autocommit `SELECT` queries over real async Neon socket I/O.
2. Both read `90 kW`, both computed `90 + 50 = 140 <= 150`, and both inserted.
3. Neon quietly stored **`190 kW > 150 kW`**, violating the depot breaker limit — while **both HTTP requests returned `200 OK`, both tool spans finished green, and both LLM replies confidently told drivers `"booked"`**.
4. **Why the tempting quick fix failed (`v1-serial-control`):** Turning `parallel_tool_calls: false` only stops *one* model turn from emitting two tool calls in parallel. In Sentry's span tree, each concurrent user emitted a single clean serial `reserve_charger` call — and **still overloaded the depot `2/2` times at `190 kW`**.

---

### 3. How I fixed it

`v2-atomic-tx` pushes concurrency control down into PostgreSQL — **never relying on the LLM prompt or tool-calling flags to enforce safety**:
1. Check out a single `pg.PoolClient`.
2. Run `BEGIN` + parameterized transaction-local timeouts (`set_config('lock_timeout', $1, true)` and `set_config('statement_timeout', $1, true)`).
3. Acquire **`SELECT pg_advisory_xact_lock($1::bigint)`** (transaction-scoped, **not** session-scoped `pg_advisory_lock`, because [Neon's PgBouncer transaction pooling](https://neon.com/docs/connect/connection-pooling) reassigns backends between transactions and would leak session locks!).
4. Re-read existing overlapping reservations, verify both bay exclusivity and the `150 kW` depot envelope using the exact half-open sweep-line in `src/domain/invariants.ts`, then `INSERT` + `COMMIT` or `ROLLBACK`.

**You can literally watch the lock serialize both agents inside Sentry's live waterfalls:**

**Winner trace `e401d29b4969481a887c7ab6dc34a29e` (`EV-B`, Bay 3 — `3.28s`, `16` spans, `COMMIT`):**
```text
└─ gen_ai.invoke_agent — invoke_agent VoltLockDispatchAgent  (3.28s)
   ├─ gen_ai.chat — chat qwen/qwen3.8-27b                    (454.61ms)
   ├─ gen_ai.execute_tool — execute_tool reserve_charger     (1.93s)
   │  ├─ db — BEGIN                                          (240.08ms)
   │  ├─ db — SELECT pg_advisory_xact_lock($1::bigint)       (240.59ms)
   │  ├─ db — SELECT ... FROM reservations                   (240.66ms)
   │  ├─ db — INSERT INTO reservations ...                   (239.73ms)
   │  └─ db — COMMIT                                         (241.37ms)
   └─ gen_ai.chat — chat qwen/qwen3.8-27b                    (896.60ms)
```

**Loser trace `86e43b1272de4ac0a3e55af35b213c1c` (`EV-A`, Bay 2 — `3.52s`, `15` spans, `ROLLBACK`, `status: ok`):**
```text
└─ gen_ai.invoke_agent — invoke_agent VoltLockDispatchAgent  (3.52s)
   ├─ gen_ai.chat — chat qwen/qwen3.8-27b                    (895.35ms)
   ├─ gen_ai.execute_tool — execute_tool reserve_charger     (1.99s)
   │  ├─ db — BEGIN                                          (241.05ms)
   │  ├─ db — SELECT pg_advisory_xact_lock($1::bigint)       (528.62ms)  ← waited for EV-B!
   │  ├─ db — SELECT ... FROM reservations                   (244.42ms)  ← saw updated 140 kW!
   │  └─ db — ROLLBACK                                       (245.36ms)
   └─ gen_ai.chat — chat qwen/qwen3.8-27b                    (626.33ms)
```

Span attributes verified directly on `86e43b12`: `status: ok`, `voltlock.mode: v2-atomic-tx`, `voltlock.peak_kw: 140`, `voltlock.outcome: rejected_capacity_exceeded`, `voltlock.rejection_reason: rejected_capacity_exceeded`.

### Why Sentry mattered here

| Sentry feature used | What it actually proved in VoltLock |
| --- | --- |
| **Unified waterfall** (`http.server` → `gen_ai.invoke_agent` → `gen_ai.chat` → `execute_tool` → `pg`) | Proved `v1-serial-control` emitted 1 tool call per turn yet still overloaded `2/2` times, and pinpointed the exact `240.59ms` vs. `528.62ms` advisory-lock wait. |
| **Concurrent parent trace** (`38d29c18`, `64` spans) | Showed both overlapping `VoltLockDispatchAgent` runs (`3.53s` & `4.27s`) side by side in one `POST /api/burst` request. |
| **Custom span status (`code: 1`) & `voltlock.*` tags** | Kept `Tool Errors` truthful (`0%` false failures across `17` `reserve_charger` calls). |
| **`gen_ai.input.messages` / `output.messages`** | Records structured prompt/reply context on `gen_ai.invoke_agent` without duplicating `gen_ai.usage.*`. |
| **AI Agents Dashboard & `Explore → Agents`** | Measured the exact `+1.73s / +94 token` safety trade-off and surfaced the `$0.45/$3.20` vs. `$0.80/$4.00` cost-lookup gap. |
| **`Conversations` (`withIsolationScope` + `setConversationId`)** | Replayed multi-turn chat `conv_multiturn_46bf3d` cleanly with zero cross-request bleed. |
| **`Issues` (`VOLTLOCK-AGENT-1`)** | Caught our real unpaced Groq Free-tier HTTP `429` error, driving configurable `paceMs` inter-burst pacing. |

---

## Traces and Screenshots

### VoltLock Live App (`https://voltlock-sentry.vercel.app`)

**Dark graphite landing page (`/`) — real `e401d29b` vs. `86e43b12` waterfall, results ledger, telemetry, and production references:**
![VoltLock dark landing page](https://raw.githubusercontent.com/toufiqfarhan0/sentry-h/main/docs/screenshots/voltlock-landing.png)

**Real-time SSE console (`/app`) — 11 full-day sessions (`145 / 150 kW`), `Unsafe` / `Serial` / `Locked` modes, 8 Neon-persisted runs, deduplicated trace copy chips:**
![VoltLock live console](https://raw.githubusercontent.com/toufiqfarhan0/sentry-h/main/docs/screenshots/voltlock-app.png)

**9-slide BlockFrame pitch deck (`/pitch`):**
![VoltLock pitch deck Slide 1](https://raw.githubusercontent.com/toufiqfarhan0/sentry-h/main/docs/screenshots/voltlock-pitch-slide1.png)
![VoltLock pitch deck Slide 4 reveal](https://raw.githubusercontent.com/toufiqfarhan0/sentry-h/main/docs/screenshots/voltlock-pitch-slide4-reveal.png)
![VoltLock pitch deck Slide 8 proof](https://raw.githubusercontent.com/toufiqfarhan0/sentry-h/main/docs/screenshots/voltlock-pitch-slide8-proof.png)

### Sentry Agent Tracing Captures (`toufiqfarhanorg/voltlock-agent`)

**Dashboards → AI Agents Overview (`dashboard/11229733`):**
![Sentry AI Agents Overview dashboard](https://raw.githubusercontent.com/toufiqfarhan0/sentry-h/main/docs/screenshots/sentry-ai-agents-dashboard.png)

**Explore → Agents (`16` runs · `36` LLM calls · `34,931` tokens · `$0.0257` est. cost · `0%` tool error rate):**
![Sentry Explore Agents](https://raw.githubusercontent.com/toufiqfarhan0/sentry-h/main/docs/screenshots/sentry-explore-agents.png)

**Winner trace `e401d29b4969481a887c7ab6dc34a29e` (`EV-B`, Bay 3 — `240.59ms` advisory lock → `COMMIT`, `3.28s`, `16` spans):**
![Sentry winner trace e401d29b COMMIT](https://raw.githubusercontent.com/toufiqfarhan0/sentry-h/main/docs/screenshots/sentry-trace-winner-e401d29b.png)

**Loser trace `86e43b1272de4ac0a3e55af35b213c1c` (`EV-A`, Bay 2 — `528.62ms` lock wait → `ROLLBACK`, `status: ok`, `3.52s`, `15` spans):**
![Sentry loser trace 86e43b12 ROLLBACK](https://raw.githubusercontent.com/toufiqfarhan0/sentry-h/main/docs/screenshots/sentry-trace-loser-86e43b12.png)

**Live concurrent burst trace `38d29c1841634c9abe54127850214287` (`POST /api/burst` — `8.25s`, `64` spans, two overlapping `VoltLockDispatchAgent` spans):**
![Sentry concurrent burst trace 38d29c18](https://raw.githubusercontent.com/toufiqfarhan0/sentry-h/main/docs/screenshots/sentry-burst-38d29c18.png)

**Multi-turn Conversations bonus (`conv_multiturn_46bf3d` — 2 turns, `7.2K` tokens, `0` errors):**
![Sentry Conversations multi-turn](https://raw.githubusercontent.com/toufiqfarhan0/sentry-h/main/docs/screenshots/sentry-conversation-multiturn.png)

### Neon Postgres Verification (`rough-bird-22801666` / `production`)

**`public.reservations` (verified `BUS-41` 90 kW + `EV-CHAT-1` 50 kW = `140 kW` right after `conv_multiturn_46bf3d`):**
![Neon Postgres reservations](https://raw.githubusercontent.com/toufiqfarhan0/sentry-h/main/docs/screenshots/neon-reservations.png)

**`public.experiment_runs` (8 real persisted run records surviving restarts):**
![Neon Postgres experiment_runs](https://raw.githubusercontent.com/toufiqfarhan0/sentry-h/main/docs/screenshots/neon-experiment-runs.png)

---

## Bonus

1. **Multi-turn Conversations (`conv_multiturn_46bf3d` & `conv_smoke_8ee127d6`):**
   - `conv_smoke_8ee127d6` (`2189c10bf02643948c085c92c7cdd8e0`): 3 LLM turns, 2 tool calls, `3,207` tokens (`2,885` in / `322` out), `$0.00232865` est. cost, `2.25s`.
   - `conv_multiturn_46bf3d`: Turn 1 (`bf44ef51b7b6432795e6586428dd5c88`, `3,263` tok, `3.63s`) booked `EV-CHAT-1` (`50 kW`, Bay 2, row `id=72` → `140 / 150 kW`). Turn 2 (`dd363d74634c49c79c49a7b86e1335f6`, `3,953` tok, `3.43s`) cleanly rejected `EV-CHAT-2` (`50 kW`, Bay 3, `status: ok`), printing the exact depot load table (`BUS-41 90 kW + EV-CHAT-1 50 kW = 140 / 150 kW`, `10 kW` remaining headroom). Total: **`7,216` tokens, `0` errors**.
2. **Sentry pricing-lookup discrepancy:**
   On Step 1 Turn 3 span `a156f94947216530` (`1,212` input tokens, `101` output tokens), Sentry attached:
   - `gen_ai.cost.input_tokens`: `0.0005454` → implied **`$0.45 / 1M` input**
   - `gen_ai.cost.output_tokens`: `0.0003232` → implied **`$3.20 / 1M` output**
   - `gen_ai.cost.total_tokens`: `0.0008686`

   Groq's published rate for `qwen/qwen3.8-27b` is **`$0.80 / $4.00` per 1M tokens**. Takeaway: treat Sentry's cost widget as an **estimate** sourced from external pricing registries, not an exact provider invoice.
3. **Domain rejections vs. Tool Errors (`0%` false failures):**
   Keeping working safety rejections at span status `ok` (`code: 1`) with `voltlock.outcome` + `voltlock.rejection_reason` prevented Sentry's `Tool Errors` panel from making the safe version look broken relative to the unsafe baseline.
4. **Real rate-limit capture (`VOLTLOCK-AGENT-1`):**
   My initial unpaced burst run hit Groq's Free-tier `10 RPM` cap and surfaced cleanly in Sentry Issues as **`VOLTLOCK-AGENT-1`** (`issues/7920537318`, Fatal, HTTP `429 rate_limit_exceeded` inside `conv_v1-serial-control_t1_5d16_b`). That pushed me to add configurable inter-burst pacing (`EXPERIMENT_PACE_MS` / CLI arg `62000`) outside `Promise.all`.
5. **Honest limitations & caveats:**
   - **Controlled baseline:** `baseline` is deliberately unlocked so the race reproduces cleanly.
   - **Groq Free-tier limits:** Observed `10 RPM / 100 RPD / 8,000 TPM` limited full-stack LLM bursts to `2` per mode in this run (paired with `10` direct Postgres trials per mode).
   - **Process-level `environment` pill:** Traces display `environment: baseline` in Sentry's header because `Sentry.init` ran once per process; the per-request tag **`voltlock.mode`** accurately records `v1-serial-control` and `v2-atomic-tx`.
   - **1-user Sentry Developer plan:** Judges view the embedded screenshots and verbatim span trees above rather than logging into my Sentry org.
   - **Preview model:** `qwen/qwen3.8-27b` is a Preview model on Groq; re-check availability when reproducing later.

### Production & real-world references
- [Open Charge Alliance: OCPP 2.0.1 Smart Charging](https://openchargealliance.org/protocols/open-charge-point-protocol/) — shared depot power limits and composite charging schedules across commercial EV sites.
- [MITRE CWE-367: Time-of-check Time-of-use (TOCTOU) Race Condition](https://cwe.mitre.org/data/definitions/367.html) — the underlying check-then-act race amplified when an LLM sits between read and write tools.
- [PostgreSQL Official Docs: Explicit & Advisory Locking](https://www.postgresql.org/docs/current/explicit-locking.html) — transaction-scoped advisory locks (`pg_advisory_xact_lock`) released automatically on `COMMIT` / `ROLLBACK`.
- [PostgreSQL Official Docs: Transaction Isolation](https://www.postgresql.org/docs/current/transaction-iso.html) — why default `READ COMMITTED` permits concurrent read-modify-write anomalies without locking.
- [Neon Docs: PgBouncer Connection Pooling](https://neon.com/docs/connect/connection-pooling) — why transaction pooling reassigns backend connections and requires transaction-scoped locks.
- [OpenTelemetry: Semantic Conventions for Generative AI](https://opentelemetry.io/docs/specs/semconv/gen-ai/) — the `gen_ai.*` span attribute standard used across Sentry Agent Tracing.
- [Sentry Docs: Agent Tracing Overview](https://docs.sentry.io/concepts/key-terms/agent-tracing/) — connecting agent runs, LLM calls, tool spans, and token usage.
- [Sentry Docs: Getting Started with Agent Tracing](https://docs.sentry.io/product/agents/getting-started/) — configuring AI Agents Dashboards, AI Spans, and Conversations.
- [Sentry Docs: Agent Tracing for Node.js](https://docs.sentry.io/platforms/javascript/guides/node/agent-tracing/) — `@sentry/node` v11 auto-instrumentation for `groq-sdk`, `pg`, and Express.
- [Sentry Docs: Node.js Manual Instrumentation](https://docs.sentry.io/platforms/javascript/guides/node/agent-tracing/manual-instrumentation/) — `gen_ai.invoke_agent`, `gen_ai.input.messages`, `gen_ai.output.messages`, and `gen_ai.execute_tool`.
- [Groq Docs: Rate Limits](https://console.groq.com/docs/rate-limits) — RPM/RPD/TPM limits explaining the real `VOLTLOCK-AGENT-1` HTTP `429` error and `62s` inter-burst pacing.

*Don't trust green logs — trace the race.*
