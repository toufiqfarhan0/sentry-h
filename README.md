# VoltLock

A 150 kW EV fast-charging depot can hold 300 kW of hardware across four bays — two 100 kW bays and two 50 kW bays. Two vehicles can charge at the same time as long as their **combined power stays at or below 150 kW** across every overlapping interval and no two vehicles share the same bay. A single-column `UNIQUE` constraint cannot express that rule.

**VoltLock** is a controlled, reproducible experiment built for the [Sentry Agent Tracing Challenge](https://dev.to/challenges/sentry-2026-12-02) to trace what happens when an AI dispatcher (`VoltLockDispatchAgent`, TypeScript + `groq-sdk` + `qwen/qwen3.8-27b` + `@sentry/node` `11.29.0` + Neon PostgreSQL) books concurrent 50 kW sessions against a pre-seeded 90 kW bus.

- **Live deployment:** https://voltlock-sentry.vercel.app
  - Landing page: `https://voltlock-sentry.vercel.app/`
  - Live console: `https://voltlock-sentry.vercel.app/app`
  - BlockFrame pitch deck (9 slides): `https://voltlock-sentry.vercel.app/pitch`

## Table of contents

- [What it is](#what-it-is)
- [Who it is for](#who-it-is-for)
- [Controlled experiment disclosure](#controlled-experiment-disclosure)
- [Important links](#important-links)
- [Built with](#built-with)
- [Prerequisites](#prerequisites)
- [Quick start](#quick-start)
- [Measured experiment results](#measured-experiment-results)
  - [10-trial Neon Postgres DB-layer proof](#10-trial-neon-postgres-db-layer-proof)
  - [Full-stack LLM + Neon + Sentry concurrent bursts](#full-stack-llm--neon--sentry-concurrent-bursts)
  - [Real 2-turn multi-turn chat (`Conversations` bonus)](#real-2-turn-multi-turn-chat-conversations-bonus)
  - [Live `pg_advisory_xact_lock` waterfall (verbatim from Sentry UI & CLI)](#live-pg_advisory_xact_lock-waterfall-verbatim-from-sentry-ui--cli)
  - [Cost lookup discrepancy observed in Sentry](#cost-lookup-discrepancy-observed-in-sentry)
  - [Why domain rejections keep span status `ok`](#why-domain-rejections-keep-span-status-ok)
- [Screenshots & traces](#screenshots--traces)
- [How this meets the challenge prompt](#how-this-meets-the-challenge-prompt)
- [Why Sentry & how it helped](#why-sentry--how-it-helped)
- [Production references](#production-references)
- [Honesty: limitations and caveats](#honesty-limitations-and-caveats)
- [How it works](#how-it-works)
- [HTTP API](#http-api)
- [Configuration](#configuration)
- [Repository layout](#repository-layout)

## What it is

VoltLock runs **one agent** (`VoltLockDispatchAgent`) with **two tools**:

- `check_depot_load(start_min, end_min)` — reads current peak kW load, remaining headroom, and active reservations over half-open intervals `[start_min, end_min)`.
- `reserve_charger(bay_id, vehicle_id, start_min, end_min, kw)` — validates bay bounds and attempts to book a charger under one of three selectable execution modes.

Frontend surfaces (`graphite-safety-orange` palette, `#18191b` background, no brand logo, no favicon — `/favicon.ico` returns `204`):

- **`/`** — dark graphite landing page (`Host Grotesk` + `JetBrains Mono`) featuring the real `v2-atomic-tx` advisory-lock waterfall, measured results ledger, and verified production references (`#references`).
- **`/app`** — real-time live console (Server-Sent Events via `GET /api/events`) with plain-English mode labels (`Unsafe` / `Serial` / `Locked` + dynamic hint), stacked SVG load envelope chart, 4 charger bays, dispatch console, multi-turn chat, 2-user concurrent burst trigger, copyable Sentry trace IDs, JSON export, and session runs ledger.
- **`/pitch`** — 9-slide BlockFrame pitch deck (`Inter` + `Space Grotesk` + `JetBrains Mono`, `b-v11` cover slide, `demo.studio` *"That's why we built VoltLock"* reveal, matching `#18191b` shell & navbar, keyboard arrows/space).

## Who it is for

- Developers instrumenting Node.js / TypeScript AI agents with `@sentry/node` v11 and open-weight models.
- Engineers inspecting how concurrency bugs show up across `gen_ai.invoke_agent`, `gen_ai.chat`, `gen_ai.execute_tool`, `http.client`, and `db` spans in one waterfall.
- Challenge judges reviewing a minimal, reproducible, honest Sentry Agent Tracing submission.

## Controlled experiment disclosure

- **`baseline` is deliberately unsafe.** It runs separate autocommit `SELECT` → check → `INSERT` queries over real Neon PostgreSQL socket I/O with no advisory lock and no `EXCLUDE` constraint. It exists strictly as the unsafe control for a reproducible comparison.
- **No fake `sleep()` calls.** Contention in `baseline` and `v1-serial-control` relies purely on real concurrent network I/O against Neon Postgres (`pool.max = 4`, pre-warmed `>= 2` connections).
- **No cherry-picking.** Every executed trial is recorded verbatim in [`docs/experiment-results.json`](docs/experiment-results.json).

## Important links

| | |
| --- | --- |
| **Challenge page** | https://dev.to/challenges/sentry-2026-12-02 |
| **Demo video (YouTube)** | https://youtu.be/4KSw8_GAnKU |
| **Live app (Vercel)** | https://voltlock-sentry.vercel.app |
| **GitHub repository** | https://github.com/toufiqfarhan0/sentry-h |
| **Required tag** | `#sentrychallenge` (`devchallenge, sentrychallenge`) |
| **Sentry project** | `toufiqfarhanorg/voltlock-agent` (Node.js) |
| **Step 1 smoke trace** | `2189c10bf02643948c085c92c7cdd8e0` (`conv_smoke_8ee127d6`) |
| **`v2-atomic-tx` winner trace (`EV-B` Bay 3, `COMMIT`)** | `e401d29b4969481a887c7ab6dc34a29e` |
| **`v2-atomic-tx` loser trace (`EV-A` Bay 2, `ROLLBACK`, 528.62ms lock wait)** | `86e43b1272de4ac0a3e55af35b213c1c` |
| **Multi-turn chat (`Conversations` bonus)** | `conv_multiturn_46bf3d` (`bf44ef51b7b6432795e6586428dd5c88`, `dd363d74634c49c79c49a7b86e1335f6`) |
| **Historical Groq 429 issue (unpaced burst)** | `VOLTLOCK-AGENT-1` (`issues/7920537318`, `conv_v1-serial-control_t1_5d16_b`) |
| **Raw experiment output** | [`docs/experiment-results.json`](docs/experiment-results.json) |
| **Spec** | [`docs/SPEC.md`](docs/SPEC.md) |
| **Demo voiceover script** | [`docs/DEMO.md`](docs/DEMO.md) |
| **DEV submission draft** | [`docs/SUBMISSION.md`](docs/SUBMISSION.md) |
| **Verified screenshots** | [`docs/screenshots/`](docs/screenshots/) |

## Built with

| Tool / Library | Purpose |
| --- | --- |
| **Node.js 22 + TypeScript** | Runtime and strict type checking (`tsc --noEmit`) |
| **`@sentry/node` `11.29.0`** | Auto-instruments `groq-sdk` (`groqIntegration`), HTTP, and `pg`; manual `gen_ai.invoke_agent` / `gen_ai.execute_tool` spans; `Conversations` via `Sentry.setConversationId` |
| **`groq-sdk`** | Open-weight model (`qwen/qwen3.8-27b`, `reasoning_effort: "none"`, `parallel_tool_calls: true/false`) |
| **Neon PostgreSQL (`pg`)** | Pooled async Postgres (`pool.max = 4`, `pg_advisory_xact_lock(1::bigint)`, parameterized `set_config` timeouts) |
| **Express 5** | Local API and static HTML serving (`/`, `/app`, `/pitch`, `204` on `/favicon.ico`) |
| **Zod** | Boundary validation for env, HTTP requests, and tool args (5-min ticks via `safeParse`) |
| **Vitest** | Offline unit tests (`tests/voltlock.test.ts` + `tests/store-and-agent.test.ts`) |

## Prerequisites

- Node.js `>= 22.0.0`
- A Sentry account (free Developer plan includes Agent Tracing; 1 user)
- A Groq API key with access to `qwen/qwen3.8-27b`
  - *Observed rate limits on Free tier:* `10` RPM, `100` RPD (`x-ratelimit-limit-requests: 100`), `8,000` TPM. Pass `62000` as the optional pace arg (`npm run experiment -- 2 62000`) when running on Free tier to avoid HTTP `429`.
- A Neon Postgres pooled connection string

## Quick start

```bash
npm install
cp .env.example .env
# Fill SENTRY_DSN, GROQ_API_KEY, and DATABASE_URL in .env (never commit .env)

# 1. Offline checks (zero API calls)
npm run typecheck
npm run build
npm test

# 2. Direct Neon Postgres 10-trial concurrency proof (zero LLM calls)
npm run db:check

# 3. Single real Groq + Sentry smoke trace
npm run smoke

# 4. Multi-mode LLM + Neon + Sentry burst runner (use 62000ms pace on Free tier)
npm run experiment -- 2 62000

# 5. Start the web UI and API (node --import loads Sentry ESM hooks first)
npm start
# Landing: http://127.0.0.1:4040/
# Console: http://127.0.0.1:4040/app
# Pitch:   http://127.0.0.1:4040/pitch
```

## Measured experiment results

### 10-trial Neon Postgres DB-layer proof (`npm run db:check`)

Seed: `BUS-41` (`90 kW`, Bay 1, `[10:00, 11:00)`). Two concurrent `50 kW` calls (`EV-A` Bay 2 + `EV-B` Bay 3):

```json
{"mode":"baseline","trials":10,"overloads":10,"valid":0,"rejections":0,"peaks":[190,190,190,190,190,190,190,190,190,190]}
{"mode":"v2-atomic-tx","trials":10,"overloads":0,"valid":10,"rejections":10,"peaks":[140,140,140,140,140,140,140,140,140,140]}
{"validBookingTest":true,"outcome":"booked","peakAfter":140}
```

### Full-stack LLM + Neon + Sentry concurrent bursts (`docs/experiment-results.json`)

Two real concurrent-user bursts per mode against Neon Postgres + Groq `qwen/qwen3.8-27b` + `@sentry/node` `11.29.0` (2 bursts per mode to respect the Free-tier `100` RPD cap):

| Mode | Trials | Overloads (`> 150 kW`) | Valid (`<= 150 kW`) | Rejections | Avg tokens | Avg latency | Trace pairs |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `baseline` | `2` | **`2 / 2`** (`190 kW`) | `0 / 2` | `0` | `3,774` | `1,938 ms` | `30b6e6bf...` / `b33463a3...`, `cfbb36ea...` / `a4404287...` |
| `v1-serial-control` (`parallel_tool_calls: false`) | `2` | **`2 / 2`** (`190 kW`) | `0 / 2` | `0` | `3,774` | `1,880 ms` | `d762051a...` / `7d6e1d6f...`, `e2392f9d...` / `48a0e531...` |
| `v2-atomic-tx` (`pg_advisory_xact_lock`) | `2` | **`0 / 2`** (`140 kW`) | **`2 / 2`** | `2` (`1`/burst) | `3,868` | `3,672 ms` | `86e43b12...` / `e401d29b...`, `1df378f6...` / `37b94fe6...` |

**Key takeaway:** Disabling `parallel_tool_calls` (`v1-serial-control`) still failed **2/2** times under concurrent users. Only `v2-atomic-tx` held `140 kW <= 150 kW`, trading **`+1.73s` avg latency** (advisory lock wait + Neon RTT + honest refusal turn) and **`+94` avg tokens (`+2.5%`)** for zero overloads.

### Real 2-turn multi-turn chat (`Conversations` bonus)

Conversation **`conv_multiturn_46bf3d`** (`v2-atomic-tx` on live Neon Postgres — verified in both Sentry Conversations UI and Neon `public.reservations` rows `71` + `72`):

- **Turn 1 (`bf44ef51b7b6432795e6586428dd5c88`, `3.63s`, `3,263` tokens):** Books `EV-CHAT-1` (`50 kW`, Bay 2, row `id=72`) → `140 / 150 kW`.
- **Turn 2 (`dd363d74634c49c79c49a7b86e1335f6`, `3.43s`, `3,953` tokens):** Rejects `EV-CHAT-2` (`50 kW`, Bay 3, `turn2Rejected: 1`, **span status `ok`**), replies with the exact depot load breakdown (`BUS-41 90 kW + EV-CHAT-1 50 kW = 140 / 150 kW`, `10 kW` headroom). Final invariant check: **`invariantOk: true`, `peak_kw: 140`**.

### Live `pg_advisory_xact_lock` waterfall (verbatim from Sentry UI & CLI)

Live 24h Sentry aggregates in `toufiqfarhanorg/voltlock-agent` (`dashboard/11229733` + `Explore → Agents`): **`16` agent runs**, **`36` LLM calls**, **`34,931` total tokens**, **`$0.0257` estimated cost**, **`20` tool calls** (`reserve_charger`: `17` calls, `0%` error rate, avg `1.10s`, P95 `2.24s`; `check_depot_load`: `3` calls, `0%` error rate, avg `161.40ms`, P95 `242.64ms`).

**Winner (`e401d29b4969481a887c7ab6dc34a29e` — `EV-B`, Bay 3, `3.28s`, `16` spans, `COMMIT`):**

```text
└─ gen_ai.invoke_agent — invoke_agent VoltLockDispatchAgent  (3.28s)
   ├─ gen_ai.chat — chat qwen/qwen3.8-27b  (454.61ms)
   ├─ gen_ai.execute_tool — execute_tool reserve_charger  (1.93s)
   │  ├─ db — BEGIN  (240.08ms)
   │  ├─ db — SELECT pg_advisory_xact_lock($1::bigint)  (240.59ms)
   │  ├─ db — SELECT ... FROM reservations  (240.66ms)
   │  ├─ db — INSERT INTO reservations ...  (239.73ms)
   │  └─ db — COMMIT  (241.37ms)
   └─ gen_ai.chat — chat qwen/qwen3.8-27b  (896.60ms)
```

**Loser (`86e43b1272de4ac0a3e55af35b213c1c` — `EV-A`, Bay 2, `3.52s`, `15` spans, `ROLLBACK`, `status: ok`):**

```text
└─ gen_ai.invoke_agent — invoke_agent VoltLockDispatchAgent  (3.52s)
   ├─ gen_ai.chat — chat qwen/qwen3.8-27b  (895.35ms)
   ├─ gen_ai.execute_tool — execute_tool reserve_charger  (1.99s)
   │  ├─ db — BEGIN  (241.05ms)
   │  ├─ db — SELECT pg_advisory_xact_lock($1::bigint)  (528.62ms)
   │  ├─ db — SELECT ... FROM reservations  (244.42ms)
   │  └─ db — ROLLBACK  (245.36ms)
   └─ gen_ai.chat — chat qwen/qwen3.8-27b  (626.33ms)
```

*(Note: Both traces display Sentry `environment: baseline` in the header because the runner shared one initialized process, while the per-request tag `voltlock.mode` accurately records `v2-atomic-tx`.)*

### Cost lookup discrepancy observed in Sentry

On Step 1 Turn 3 (`a156f94947216530`: `1,212` input tokens, `101` output tokens), Sentry attached:

- `gen_ai.cost.input_tokens`: `0.0005454` → implied **`$0.45 / 1M` input**
- `gen_ai.cost.output_tokens`: `0.0003232` → implied **`$3.20 / 1M` output**
- `gen_ai.cost.total_tokens`: `0.0008686`

Groq's published rate for `qwen/qwen3.8-27b` is `$0.80 / $4.00` per 1M tokens. Treat Sentry's cost widget as an **estimate** sourced from external registries, not an exact provider invoice.

### Why domain rejections keep span status `ok`

When `v2-atomic-tx` correctly refuses a booking that would exceed 150 kW, that rejection is **working safety logic — not a crash**. Marking it `internal_error` would make Sentry's `Tool Errors` chart penalize the safe version relative to the unsafe baseline. Instead, `src/agent.ts` keeps span status `ok` (`code: 1`) and attaches `voltlock.outcome`, `voltlock.rejection_reason`, and `voltlock.peak_kw`, reserving `internal_error` strictly for real unexpected exceptions.

## Screenshots & traces

### VoltLock UI (dark graphite theme, real-time SSE, no logo / no favicon)

| Dark landing page (`/`) | Real-time console (`/app`) |
| --- | --- |
| ![VoltLock dark landing page](docs/screenshots/voltlock-landing.png) | ![VoltLock live console](docs/screenshots/voltlock-app.png) |

| Pitch Slide 1 (`b-v11` cover) | Pitch Slide 4 (reveal) | Pitch Slide 8 (real proof) |
| --- | --- | --- |
| ![Pitch Slide 1](docs/screenshots/voltlock-pitch-slide1.png) | ![Pitch Slide 4 reveal](docs/screenshots/voltlock-pitch-slide4-reveal.png) | ![Pitch Slide 8 proof](docs/screenshots/voltlock-pitch-slide8-proof.png) |

### Live Sentry Agent Tracing captures (`toufiqfarhanorg/voltlock-agent`)

#### Dashboards → AI Agents Overview (`dashboard/11229733`)
![Sentry AI Agents Overview dashboard](docs/screenshots/sentry-ai-agents-dashboard.png)

#### Explore → Agents (`16` runs · `36` LLM calls · `34,931` tokens · `$0.0257` · `0%` tool error rate)
![Sentry Explore Agents](docs/screenshots/sentry-explore-agents.png)

#### Winner trace `e401d29b4969481a887c7ab6dc34a29e` (`EV-B`, Bay 3 — `240.59ms` lock → `COMMIT`)
![Sentry winner trace e401d29b COMMIT](docs/screenshots/sentry-trace-winner-e401d29b.png)

#### Loser trace `86e43b1272de4ac0a3e55af35b213c1c` (`EV-A`, Bay 2 — `528.62ms` lock wait → `ROLLBACK`, `status: ok`)
![Sentry loser trace 86e43b12 ROLLBACK](docs/screenshots/sentry-trace-loser-86e43b12.png)

#### Multi-turn Conversations bonus (`conv_multiturn_46bf3d` — `7.2K` tokens · `0` errors)
![Sentry Conversations multi-turn](docs/screenshots/sentry-conversation-multiturn.png)

#### Neon Postgres `public.reservations` & `public.experiment_runs` (`rough-bird-22801666` / `production`)
![Neon Postgres reservations](docs/screenshots/neon-reservations.png)
![Neon Postgres experiment runs](docs/screenshots/neon-experiment-runs.png)

#### Live concurrent burst trace `38d29c1841634c9abe54127850214287` (`POST /api/burst` — `8.25s`, `64` spans, 2 overlapping agents)
![Sentry concurrent burst trace 38d29c18](docs/screenshots/sentry-burst-38d29c18.png)

## How this meets the challenge prompt

- **Contest window & tags:** December 9–27, 2026 (`11:59 PM PST` / Dec 28 `1:29 PM IST`); winners announced January 7, 2027. Required tags: `devchallenge, sentrychallenge` (`#sentrychallenge`).
- **Model calls, tool calls, tokens, and DB spans in Sentry:** Live traces across all 3 modes verified in `toufiqfarhanorg/voltlock-agent`.
- **Performance (latency, tokens, cost):** Real numbers measured directly from Neon + Groq + Sentry (`baseline` `1,938 ms / 3,774 tok` vs. `v2-atomic-tx` `3,672 ms / 3,868 tok`, `+1.73s / +94 tok`), including the `$0.45/$3.20` vs. `$0.80/$4.00` cost discrepancy.
- **What went wrong & how fixed:** `baseline` (`10/10` DB, `2/2` LLM) and `v1-serial-control` (`2/2` LLM) overloaded to `190 kW`; `v2-atomic-tx` held `140 kW` (`0/10` DB, `0/2` LLM).
- **Traces and screenshots:** All 11 verified PNG captures embedded above and stored in [`docs/screenshots/`](docs/screenshots/).
- **Bonus — Conversations & real error capture:** `conv_smoke_8ee127d6`, `conv_multiturn_46bf3d`, and real historical Groq `429` issue `VOLTLOCK-AGENT-1` (`issues/7920537318`).
- **Open-weight model & open-source harness:** `qwen/qwen3.8-27b` + small MIT-licensed TypeScript agent loop.
- **Demo & testing access:** Narrated video script ready in [`docs/DEMO.md`](docs/DEMO.md). Because Sentry's free Developer plan includes 1 user, judges inspect the embedded screenshots above and can reproduce every run locally via `.env.example` (zero login required inside VoltLock itself).
- **Judging criteria alignment:** Meaningful use of Sentry Agent Tracing (AI Agents Dashboard, AI Spans waterfall, Conversations, span-status discipline for domain rejections), clear trace explanations (exact ms & trace IDs), and originality (multi-bay shared-kW depot race with real Postgres advisory locks).

## Why Sentry & how it helped

Flat logs and LLM replies could not catch this bug: both `baseline` and `v1-serial-control` returned HTTP `200 OK`, tool status `ok`, and confident `"booked"` prose while Neon hit `190 / 150 kW`. Sentry Agent Tracing closed that gap with concrete, measurable proof:

| What Sentry feature we used | What it actually proved in VoltLock |
| --- | --- |
| **Unified trace waterfall** (`http.server` → `gen_ai.invoke_agent` → `gen_ai.chat` → `gen_ai.execute_tool` → `pg` `db`) | Showed `v1-serial-control` (`parallel_tool_calls: false`) emitted only one tool call per turn yet **still** raced across concurrent users (`2/2` overloads). In `v2-atomic-tx`, it exposed the exact lock wait: `e401d29b` (`EV-B`) acquired `pg_advisory_xact_lock` in **`240.59ms`** (`COMMIT`), while `86e43b12` (`EV-A`) waited **`528.62ms`**, re-read `140 kW`, and ran `ROLLBACK`. |
| **Concurrent burst parent trace** (`POST /api/burst`, `38d29c1841634c9abe54127850214287`) | Captured both simultaneous `VoltLockDispatchAgent` runs (`3.5s` & `4.2s`) inside one `8.25s`, `64`-span trace (`3,217 + 3,337 = 6,554` tokens). |
| **Manual span status & `voltlock.*` tags** (`code: 1` on domain refusal) | Kept Sentry's `Tool Errors` panel truthful (`0%` false failure rate across `17` `reserve_charger` calls) instead of penalizing safe capacity rejections. |
| **Structured `gen_ai.input.messages` / `gen_ai.output.messages`** | Records full prompt/reply context directly on `gen_ai.invoke_agent` per official Sentry Node.js manual-instrumentation docs, alongside `voltlock.llm_calls`, `voltlock.tool_calls`, and `voltlock.rejected_count`. |
| **AI Agents Dashboard & `Explore → Agents`** | Measured the real cost of safety (`+1.73s` avg latency, `+94` avg tokens / `+2.5%`) and caught the pricing-lookup mismatch (`$0.45 / $3.20` Sentry est. vs. `$0.80 / $4.00` Groq published). |
| **Conversations (`withIsolationScope` + `setConversationId`)** | Replayed multi-turn chat `conv_multiturn_46bf3d` (`7.2K` tokens, `0` errors) without cross-request bleed under `Promise.all`. |
| **Issues (`Sentry.captureException`)** | Automatically surfaced our unpaced Groq Free-tier `429` (`VOLTLOCK-AGENT-1`), which directly drove adding configurable inter-burst pacing (`paceMs`). |

## Production references

All external links below returned HTTP `200`:

- [Open Charge Alliance: OCPP 2.0.1 Smart Charging](https://openchargealliance.org/protocols/open-charge-point-protocol/) — shared site power limits and composite charging schedules across commercial EV depots.
- [PostgreSQL Docs: Explicit & Advisory Locking](https://www.postgresql.org/docs/current/explicit-locking.html) — transaction-scoped locks (`pg_advisory_xact_lock`) release automatically on `COMMIT` / `ROLLBACK`.
- [Neon Docs: PgBouncer Connection Pooling](https://neon.com/docs/connect/connection-pooling) — why transaction pooling requires transaction-scoped primitives instead of session-level locks.
- [Sentry Docs: Agent Tracing Overview](https://docs.sentry.io/concepts/key-terms/agent-tracing/) — how agent runs, LLM calls, tool spans, and token usage connect in one waterfall.
- [Sentry Docs: Agent Tracing for Node.js](https://docs.sentry.io/platforms/javascript/guides/node/agent-tracing/) — `@sentry/node` instrumentation, `gen_ai` attributes, and multi-turn `Conversations`.

## Honesty: limitations and caveats

- **Developer plan = 1 Sentry user:** Judges cannot log into the Sentry org UI; annotated screenshots in [`docs/screenshots/`](docs/screenshots/) and exported span trees carry the proof.
- **Controlled baseline:** `baseline` is deliberately unlocked to make the race measurable.
- **Groq Free-tier caps & `VOLTLOCK-AGENT-1`:** Observed `10 RPM / 100 RPD / 8,000 TPM` capped full-stack LLM bursts at `2` per mode in this run (with `10` trials/mode measured directly at the Neon Postgres layer). An initial unpaced run hit HTTP `429` and created unresolved issue `VOLTLOCK-AGENT-1` (`conv_v1-serial-control_t1_5d16_b`).
- **Process-level Sentry environment tag:** Because `Sentry.init({ environment })` runs once per process, `voltlock.mode` (tag + span attribute) is the authoritative mode selector on concurrent experiment traces.
- **Preview model:** `qwen/qwen3.8-27b` is a Preview model on Groq; re-check availability before reproducing later.
- **Extra Neon services:** Only Neon **Postgres** (`DATABASE_URL`) is wired into VoltLock to keep the challenge submission minimal and login-free for judges.
- **Video pending:** Record the narrated video from [`docs/DEMO.md`](docs/DEMO.md) and embed the link in [`docs/SUBMISSION.md`](docs/SUBMISSION.md) before publishing on DEV.

## How it works

1. `src/domain/invariants.ts` performs an exact half-open interval sweep-line (`[start_min, end_min)`, departures `-kw` sorted before arrivals `+kw`) checking depot cap (`<= 150 kW`), physical bay exclusivity, and per-bay hardware cap.
2. `src/db/store.ts` exposes `reserveCharger(params, mode)` — unlocked autocommit queries for `baseline`/`v1-serial-control`, and a single checked-out `PoolClient` holding `pg_advisory_xact_lock(1::bigint)` with parameterized `set_config` timeouts for `v2-atomic-tx`.
3. `src/agent.ts` wraps each run in `Sentry.withIsolationScope` + `Sentry.setConversationId`, uses `safeParse` on LLM tool args so invalid tool inputs produce clean `rejected_invalid_input` outcomes (status `ok`), and lets `groqIntegration` auto-emit `gen_ai.chat` spans ending strictly before tool execution spans.

## HTTP API

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/` | Landing page |
| `GET` | `/app` | Live console |
| `GET` | `/pitch` | BlockFrame 9-slide pitch deck |
| `GET` | `/api/health` | Config readiness (no secret values) |
| `GET` | `/api/state` | Bays, reservations, invariant report, recent runs |
| `GET` | `/api/events` | Real-time SSE stream pushing `state` updates to open `/app` tabs |
| `POST` | `/api/seed` | Resets Bay 1 to `BUS-41` (`90 kW`, `[10:00, 11:00)`) |
| `POST` | `/api/seed-day` | Loads valid full-day schedule (11 sessions, `08:00–14:00`, `<= 150 kW`, keeping `[10:00, 11:00)` at `90 kW`) |
| `POST` | `/api/dispatch` | Single or follow-up turn (`mode`, `prompt`, optional `conversationId`) |
| `POST` | `/api/burst` | Fires 2 concurrent HTTP/agent requests (`EV-A` Bay 2 + `EV-B` Bay 3) |
| `GET` | `/favicon.ico` | Returns `204 No Content` |

## Configuration

See [`.env.example`](.env.example). Never commit `.env` (ignored via `.gitignore`).

| Variable | Purpose |
| --- | --- |
| `SENTRY_DSN` | Sentry project DSN (`toufiqfarhanorg/voltlock-agent`) |
| `SENTRY_ENVIRONMENT` | Default Sentry environment (`baseline`) |
| `SENTRY_RELEASE` | Release identifier (`voltlock@1.0.0`) |
| `GROQ_API_KEY` | Groq API key |
| `GROQ_MODEL` | Model ID (`qwen/qwen3.8-27b`) |
| `DATABASE_URL` | Neon Postgres pooled URL |
| `DATABASE_URL_UNPOOLED` | Neon Postgres direct URL |
| `PORT` | HTTP port (`4040`) |

## Repository layout

```text
src/
  instrument.ts              Sentry SDK init (loaded via node --import)
  config.ts                  Zod-validated env config and constants
  agent.ts                   Single dispatch agent (check_depot_load, reserve_charger)
  server.ts                  Express 5 API + static routes (/, /app, /pitch)
  domain/
    types.ts                 Domain types
    invariants.ts            Sweep-line load timeline and invariant checker
  db/
    schema.sql               Minimal Postgres schema (depots, bays, reservations, experiment_runs)
    store.ts                 Unlocked (baseline/v1) and advisory-locked (v2) writes + run persistence
scripts/
  smoke.ts                   Step 1 real trace script (npm run smoke)
  db-check.ts                10-trial real Neon Postgres concurrency script (npm run db:check)
  seed-history.ts            Seeds valid 11-row full-day schedule + real measured runs into Neon (npm run seed:history)
  experiment.ts              Multi-mode LLM + Neon + Sentry burst runner (npm run experiment)
tests/
  voltlock.test.ts           Offline invariant tests (5 tests)
  store-and-agent.test.ts    Offline store locking, schedule invariant, and Sentry span-status tests (5 tests)
public/
  landing.html / landing.css Landing page (Host Grotesk + JetBrains Mono)
  index.html / styles.css / app.js  Live console (/app — no logo, no favicon)
  pitch.html / pitch.css / pitch.js 9-slide BlockFrame pitch deck (/pitch)
docs/
  SPEC.md                    Reduced-scope specification
  DEMO.md                    Narrated demo video script (boxed-b11 rhythm)
  SUBMISSION.md              DEV challenge submission draft (all 7 template sections)
  experiment-results.json    Raw measured experiment JSON
  screenshots/               Verified Sentry, Neon, and VoltLock captures
```
