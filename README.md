# VoltLock

A 150 kW EV fast-charging depot can hold 300 kW of hardware across four bays — two 100 kW bays and two 50 kW bays. Two vehicles can charge at the same time as long as their **combined power stays at or below 150 kW** across every overlapping interval and no two vehicles share the same bay. A single-column `UNIQUE` constraint cannot express that rule.

**VoltLock** is a controlled, reproducible experiment built for the [Sentry Agent Tracing Challenge](https://dev.to/challenges/sentry-2026-12-02) to trace what happens when an AI dispatcher (`VoltLockDispatchAgent`, TypeScript + `groq-sdk` + `qwen/qwen3.8-27b` + `@sentry/node` `11.29.0` + Neon PostgreSQL) books concurrent 50 kW sessions against a pre-seeded 90 kW bus. Don’t trust green logs — trace the race.

Live app: [voltlock-sentry.vercel.app](https://voltlock-sentry.vercel.app) · Console: [/app](https://voltlock-sentry.vercel.app/app) · Pitch: [/pitch](https://voltlock-sentry.vercel.app/pitch) · DEV post: [Read submission](https://dev.to/toufiq_farhan/voltlock-why-green-logs-missed-a-190-kw-ev-depot-race-and-how-sentry-agent-tracing-exposed-it-2524). Clone this repo and follow [Quick start](#quick-start) to run the same stack locally. Watch the demo on [YouTube](https://youtu.be/4KSw8_GAnKU).

## Table of contents

- [What it is](#what-it-is)
- [Who it is for](#who-it-is-for)
- [Controlled experiment disclosure](#controlled-experiment-disclosure)
- [Important links](#important-links)
- [Built with](#built-with)
- [Prerequisites](#prerequisites)
- [Quick start](#quick-start)
- [Sentry Agent Tracing verification](#sentry-agent-tracing-verification)
  - [Judge VoltLock in 60 seconds](#judge-voltlock-in-60-seconds)
  - [The failure Sentry catches](#the-failure-sentry-catches)
  - [How this meets the challenge prompt](#how-this-meets-the-challenge-prompt)
  - [Three execution modes](#three-execution-modes)
  - [The telemetry contract](#the-telemetry-contract)
  - [How the live lock check decides](#how-the-live-lock-check-decides)
  - [How the controlled race was produced](#how-the-controlled-race-was-produced)
  - [Why Sentry & how it helped](#why-sentry--how-it-helped)
- [Measured experiment results](#measured-experiment-results)
  - [10-trial Neon Postgres DB-layer proof](#10-trial-neon-postgres-db-layer-proof)
  - [Full-stack LLM + Neon + Sentry concurrent bursts](#full-stack-llm--neon--sentry-concurrent-bursts)
  - [Live distributed burst from the UI (`38d29c18`)](#live-distributed-burst-from-the-ui-38d29c18)
  - [Real 2-turn multi-turn chat (`Conversations` bonus)](#real-2-turn-multi-turn-chat-conversations-bonus)
  - [Live `pg_advisory_xact_lock` waterfall (verbatim from Sentry UI & CLI)](#live-pg_advisory_xact_lock-waterfall-verbatim-from-sentry-ui--cli)
  - [Cost lookup discrepancy observed in Sentry](#cost-lookup-discrepancy-observed-in-sentry)
  - [Why domain rejections keep span status `ok`](#why-domain-rejections-keep-span-status-ok)
- [Screenshots & traces](#screenshots--traces)
- [How it works](#how-it-works)
  - [What the operator does](#what-the-operator-does)
  - [Dispatch and burst lifecycle](#dispatch-and-burst-lifecycle)
  - [Why `pg_advisory_xact_lock` over Neon pooling](#why-pg_advisory_xact_lock-over-neon-pooling)
  - [Exact half-open sweep-line invariants](#exact-half-open-sweep-line-invariants)
  - [Real-time Server-Sent Events sync](#real-time-server-sent-events-sync)
  - [What happens on rate limits, errors, or invalid tool inputs](#what-happens-on-rate-limits-errors-or-invalid-tool-inputs)
- [Sentry Agent Tracing in this application](#sentry-agent-tracing-in-this-application)
  - [SDK initialization order](#sdk-initialization-order)
  - [Automatic vs. manual span map](#automatic-vs-manual-span-map)
  - [Isolation scopes and Conversations](#isolation-scopes-and-conversations)
  - [Domain rejections vs. real Tool Errors](#domain-rejections-vs-real-tool-errors)
  - [Where every signal appears in Sentry](#where-every-signal-appears-in-sentry)
  - [Real rate-limit capture (`VOLTLOCK-AGENT-1`)](#real-rate-limit-capture-voltlock-agent-1)
  - [Serverless flush on Vercel](#serverless-flush-on-vercel)
- [Frontend UI](#frontend-ui)
- [HTTP API](#http-api)
- [Database, storage, and persistence](#database-storage-and-persistence)
- [Configuration](#configuration)
- [Example run](#example-run)
- [Testing & verification](#testing--verification)
- [Production deployment (Vercel)](#production-deployment-vercel)
- [Production references](#production-references)
- [Honesty: limitations and caveats](#honesty-limitations-and-caveats)
- [Repository layout](#repository-layout)
- [License](#license)

## What it is

VoltLock is an **EV fast-charging depot concurrency lab and Sentry Agent Tracing demo**. It runs **one agent** (`VoltLockDispatchAgent`) with **two tools**:

- `check_depot_load(start_min, end_min)` — reads current peak kW load, remaining headroom, and active reservations over half-open intervals `[start_min, end_min)`.
- `reserve_charger(bay_id, vehicle_id, start_min, end_min, kw)` — validates bay bounds and attempts to book a charger under one of three selectable execution modes.

Frontend surfaces (`graphite-safety-orange` palette, `#18191b` background, no brand logo, no favicon — `/favicon.ico` returns `204`):

- **`/`** — dark graphite landing page (`Host Grotesk` + `JetBrains Mono`) featuring the real `v2-atomic-tx` advisory-lock waterfall, measured results ledger, *"Why Sentry"* breakdown, and verified production references (`#references`).
- **`/app`** — real-time live console (Server-Sent Events via `GET /api/events`) with plain-English mode labels (`Unsafe` / `Serial` / `Locked` + dynamic zero-shift hint), stacked SVG load envelope chart, 4 charger bays, full-day schedule loader, dispatch console, multi-turn chat, 2-user concurrent burst trigger, copyable 32-char Sentry trace IDs, JSON export, and Neon-persisted session runs ledger.
- **`/pitch`** — 9-slide BlockFrame pitch deck (`Inter` + `Space Grotesk` + `JetBrains Mono`, `b-v11` cover slide, `demo.studio` *"That's why we built VoltLock"* reveal, matching `#18191b` shell & navbar, keyboard arrows/space).

## Who it is for

- **Developers instrumenting Node.js / TypeScript AI agents** with `@sentry/node` v11 and open-weight models (Groq `qwen/qwen3.8-27b`).
- **Engineers debugging silent concurrency bugs** — seeing how Time-of-Check to Time-of-Use (TOCTOU / CWE-367) races look across `http.server`, `gen_ai.invoke_agent`, `gen_ai.chat`, `gen_ai.execute_tool`, and PostgreSQL `db` spans in one waterfall.
- **Teams running pooled Postgres (Neon / PgBouncer)** behind concurrent tool-calling agents who need transaction-scoped locking (`pg_advisory_xact_lock`) instead of session-scoped locks.
- **Challenge judges** reviewing a minimal, login-free, reproducible, honest Sentry Agent Tracing submission.

## Controlled experiment disclosure

- **`baseline` is deliberately unsafe.** It runs separate autocommit `SELECT` → check → `INSERT` queries over real Neon PostgreSQL socket I/O with no advisory lock and no `EXCLUDE` constraint. It exists strictly as the unsafe control for a reproducible comparison.
- **No fake `sleep()` calls.** Contention in `baseline` and `v1-serial-control` relies purely on real concurrent network I/O against Neon Postgres (`pool.max = 4`, pre-warmed `>= 2` connections).
- **No cherry-picking.** Every executed trial is recorded verbatim in [`docs/experiment-results.json`](docs/experiment-results.json) and persisted in Neon Postgres (`experiment_runs`).

## Important links

| | |
| --- | --- |
| **Challenge page** | https://dev.to/challenges/sentry-2026-12-02 |
| **Published DEV submission** | https://dev.to/toufiq_farhan/voltlock-why-green-logs-missed-a-190-kw-ev-depot-race-and-how-sentry-agent-tracing-exposed-it-2524 |
| **Demo video (YouTube)** | https://youtu.be/4KSw8_GAnKU |
| **Live app (Vercel — no login)** | https://voltlock-sentry.vercel.app |
| **Live console (`/app`)** | https://voltlock-sentry.vercel.app/app |
| **9-slide pitch deck (`/pitch`)** | https://voltlock-sentry.vercel.app/pitch |
| **GitHub repository (MIT)** | https://github.com/toufiqfarhan0/sentry-h |
| **Required challenge tag** | `#sentrychallenge` (`devchallenge, sentrychallenge`) |
| **Sentry project** | `toufiqfarhanorg/voltlock-agent` (Node.js) |
| **AI Agents Overview dashboard** | https://toufiqfarhanorg.sentry.io/dashboard/11229733/ |
| **Explore → Agents (`Conversations`)** | https://toufiqfarhanorg.sentry.io/explore/agents/ |
| **Step 1 smoke trace** | `2189c10bf02643948c085c92c7cdd8e0` (`conv_smoke_8ee127d6`) |
| **`v2-atomic-tx` winner (`EV-B` Bay 3, `COMMIT`)** | https://toufiqfarhanorg.sentry.io/explore/traces/trace/e401d29b4969481a887c7ab6dc34a29e/ |
| **`v2-atomic-tx` loser (`EV-A` Bay 2, `ROLLBACK`)** | https://toufiqfarhanorg.sentry.io/explore/traces/trace/86e43b1272de4ac0a3e55af35b213c1c/ |
| **Live burst trace (`POST /api/burst`, `64` spans)** | https://toufiqfarhanorg.sentry.io/explore/traces/trace/38d29c1841634c9abe54127850214287/ |
| **Multi-turn chat (`Conversations` bonus)** | `conv_multiturn_46bf3d` (`bf44ef51b7b6432795e6586428dd5c88`, `dd363d74634c49c79c49a7b86e1335f6`) |
| **Historical Groq 429 issue (`VOLTLOCK-AGENT-1`)** | https://toufiqfarhanorg.sentry.io/issues/7920537318/?project=4512670023155712 |
| **Raw experiment output** | [`docs/experiment-results.json`](docs/experiment-results.json) |
| **Spec** | [`docs/SPEC.md`](docs/SPEC.md) |
| **Demo voiceover script & M:SS table** | [`docs/DEMO.md`](docs/DEMO.md) |
| **DEV submission markdown** | [`docs/SUBMISSION.md`](docs/SUBMISSION.md) |
| **Verified screenshots (13 PNGs)** | [`docs/screenshots/`](docs/screenshots/) |

## Built with

| Tool / Library | Purpose |
| --- | --- |
| **Node.js 22 + TypeScript** | Runtime and strict type checking (`tsc --noEmit`, `noUncheckedIndexedAccess`) |
| **`@sentry/node` `11.29.0`** | Auto-instruments `groq-sdk` (`groqIntegration`), HTTP, and `pg`; manual `gen_ai.invoke_agent` / `gen_ai.execute_tool` spans; `Conversations` via `Sentry.setConversationId` |
| **`groq-sdk`** | Open-weight model (`qwen/qwen3.8-27b`, `reasoning_effort: "none"`, `parallel_tool_calls: true/false`) |
| **Neon PostgreSQL (`pg`)** | Pooled async Postgres (`pool.max = 4`, `pg_advisory_xact_lock(1::bigint)`, parameterized `set_config` timeouts, `experiment_runs` persistence) |
| **Express 5** | Local and Vercel serverless API, SSE stream (`/api/events`), static HTML serving (`/`, `/app`, `/pitch`, `204` on `/favicon.ico`) |
| **Zod** | Boundary validation for env, HTTP requests, and tool args (5-min ticks via `safeParse`) |
| **Vitest** | Offline unit tests (`tests/voltlock.test.ts` + `tests/store-and-agent.test.ts`, **10/10 passing**) |
| **Vercel** | Production hosting (`voltlock-sentry.vercel.app`) with encrypted env secrets and `maxDuration: 60` |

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

# 3. Seed valid 11-row full-day schedule + real measured runs into Neon (zero LLM calls)
npm run seed:history

# 4. Single real Groq + Sentry smoke trace
npm run smoke

# 5. Multi-mode LLM + Neon + Sentry burst runner (use 62000ms pace on Free tier)
npm run experiment -- 2 62000

# 6. Start the web UI and API (node --import loads Sentry ESM hooks first)
npm start
# Landing: http://127.0.0.1:4040/
# Console: http://127.0.0.1:4040/app
# Pitch:   http://127.0.0.1:4040/pitch
```

## Sentry Agent Tracing verification

The challenge asks for a real agent sending model calls, tool calls, and token usage to Sentry — and using those traces to explain performance, what went wrong, and how it was fixed. VoltLock instruments every layer from Express HTTP down to PostgreSQL locks with zero mocks.

### Judge VoltLock in 60 seconds

**Live console (no login required): [voltlock-sentry.vercel.app/app](https://voltlock-sentry.vercel.app/app)** · **Video walkthrough: [youtu.be/4KSw8_GAnKU](https://youtu.be/4KSw8_GAnKU)** · **DEV post: [Read full write-up](https://dev.to/toufiq_farhan/voltlock-why-green-logs-missed-a-190-kw-ev-depot-race-and-how-sentry-agent-tracing-exposed-it-2524)**

Four numbers, all reproducible from this repository:

| | |
| --- | --- |
| **`10 / 10` → `0 / 10`** | direct Neon Postgres overloads (`190 kW`) dropped to zero with `pg_advisory_xact_lock(1::bigint)` (`npm run db:check`) |
| **`2 / 2` → `0 / 2`** | full-stack LLM burst overloads — even `v1-serial-control` (`parallel_tool_calls: false`) still hit `190 kW` `2/2` times |
| **`241 ms` vs. `529 ms`** | real advisory-lock acquisition time in Sentry: winner `e401d29b` (`COMMIT`) vs. loser `86e43b12` (`ROLLBACK`) |
| **`0%` false errors** | expected capacity refusals keep span status `ok` (`code: 1`) across `17` `reserve_charger` calls in Sentry |

```bash
# Fastest judge check in the browser (0 setup, 0 login):
# 1. Open https://voltlock-sentry.vercel.app/app
#    -> Verify Peak 145 / 150 kW, 11 full-day sessions, 8 Neon-persisted runs, postgres=connected
# 2. Toggle Unsafe / Serial / Locked in the top bar (live explanation updates with zero shift)
# 3. Click "Load full day" or "Reset 90 kW seed" (syncs live across open tabs via SSE /api/events)
# 4. Click any Trace ID chip to copy the full 32-char Sentry ID, or click "Export JSON"

# Fastest local reproduction (zero LLM calls, zero Groq quota used):
npm run typecheck && npm run build && npm test   # expect: 0 errors, 10/10 passed
npm run db:check                                  # expect: baseline 10/10 overload, v2 0/10 overload
```

*(Because Sentry's free Developer plan allows **1 user**, judges cannot log into the Sentry org directly — all 13 verified screenshots and verbatim CLI span trees are embedded below, alongside direct Sentry URLs.)*

### The failure Sentry catches

Everything below is real output produced by Groq `qwen/qwen3.8-27b`, Neon PostgreSQL, and `@sentry/node` `11.29.0`.

With `BUS-41` holding `90 kW` on Bay 1 (`[10:00, 11:00)`), two concurrent users request `50 kW` on Bay 2 (`EV-A`) and Bay 3 (`EV-B`):

```text
FLAT LOGS (misleading — looks healthy):
  POST /api/burst   200 OK
  EV-A reserve_charger -> ok  ("Booked Bay 2 for EV-A at 50 kW")
  EV-B reserve_charger -> ok  ("Booked Bay 3 for EV-B at 50 kW")

REAL NEON POSTGRES STATE (baseline & v1-serial-control):
  Bay 1: BUS-41 (90 kW) + Bay 2: EV-A (50 kW) + Bay 3: EV-B (50 kW)
  Combined load: 190 kW > 150 kW breaker limit  [INVARIANT VIOLATION]
```

And the exact **fix**, captured simultaneously in Sentry's live waterfall (`v2-atomic-tx` burst #1):

```text
WINNER  e401d29b (EV-B, Bay 3) — acquired lock in 240.59ms -> INSERT -> COMMIT (140 kW)
LOSER   86e43b12 (EV-A, Bay 2) — waited   lock    528.62ms -> SELECT (140 kW) -> ROLLBACK (status: ok)
```

Read those two lines together:
- **In `baseline` and `v1-serial-control`**, flat logs and LLM replies say `"booked"` while the depot silently trips at **`190 kW`**.
- **In `v2-atomic-tx`**, Sentry makes the invisible Postgres serialization queue visible down to the millisecond — and keeps the refusal span `ok` (`code: 1`) so Sentry's `Tool Errors` chart does not punish safe code.

### How this meets the challenge prompt

- **Contest window & tags:** December 9–27, 2026 (`11:59 PM PST` / Dec 28 `1:29 PM IST`); winners announced January 7, 2027. Required tags: `devchallenge, sentrychallenge` (`#sentrychallenge`).
- **Published DEV post:** https://dev.to/toufiq_farhan/voltlock-why-green-logs-missed-a-190-kw-ev-depot-race-and-how-sentry-agent-tracing-exposed-it-2524 *(verified `HTTP 200`, all 7 template `<h2>` sections, `Some AI (AI-assisted)` disclosure, all 13/13 screenshots live on `media2.dev.to`, YouTube embed `4KSw8_GAnKU`)*.
- **Model calls, tool calls, tokens, and DB spans in Sentry:** Live traces across all 3 modes verified in `toufiqfarhanorg/voltlock-agent`.
- **Performance (latency, tokens, cost):** Real numbers measured directly from Neon + Groq + Sentry (`baseline` `1,938 ms / 3,774 tok` vs. `v2-atomic-tx` `3,672 ms / 3,868 tok`, `+1.73s / +94 tok`), including the `$0.45/$3.20` vs. `$0.80/$4.00` cost discrepancy.
- **What went wrong & how fixed:** `baseline` (`10/10` DB, `2/2` LLM) and `v1-serial-control` (`2/2` LLM) overloaded to `190 kW`; `v2-atomic-tx` held `140 kW` (`0/10` DB, `0/2` LLM).
- **Traces and screenshots:** All 13 verified PNG captures embedded below and stored in [`docs/screenshots/`](docs/screenshots/).
- **Bonus — Conversations & real error capture:** `conv_smoke_8ee127d6`, `conv_multiturn_46bf3d`, and real historical Groq `429` issue `VOLTLOCK-AGENT-1` (`issues/7920537318`).
- **Open-weight model & open-source harness:** `qwen/qwen3.8-27b` + small MIT-licensed TypeScript agent loop.
- **Demo & testing access:** Live YouTube demo ([youtu.be/4KSw8_GAnKU](https://youtu.be/4KSw8_GAnKU)) **and** live login-free Vercel app ([voltlock-sentry.vercel.app](https://voltlock-sentry.vercel.app)). Because Sentry's free Developer plan includes 1 user, judges inspect the embedded screenshots above and can reproduce every run locally via `.env.example`.
- **Judging criteria alignment:** Meaningful use of Sentry Agent Tracing (AI Agents Dashboard, AI Spans waterfall, Conversations, span-status discipline for domain rejections), clear trace explanations (exact ms & trace IDs), and originality (multi-bay shared-kW depot race with real Postgres advisory locks).

### Three execution modes

| UI Label | Internal `voltlock.mode` | `parallel_tool_calls` | Postgres write path | Outcome under 2-user burst |
| --- | --- | --- | --- | --- |
| **`Unsafe`** | `baseline` | `true` | Separate autocommit `SELECT` → check → `INSERT` (deliberately unlocked) | **190 kW overload** (`10/10` DB, `2/2` LLM) |
| **`Serial`** | `v1-serial-control` | `false` | Same unlocked autocommit queries | **190 kW overload** (`2/2` LLM — proves single-turn flag cannot stop multi-user races) |
| **`Locked`** | `v2-atomic-tx` | `true` | Single `PoolClient`: `BEGIN` → `set_config` timeouts → `pg_advisory_xact_lock(1::bigint)` → check → `INSERT`/`COMMIT` or `ROLLBACK` | **140 kW safe** (`0/10` DB, `0/2` LLM, clean refusal) |

### The telemetry contract

Defined in [`docs/SPEC.md`](docs/SPEC.md) and enforced by unit tests in [`tests/store-and-agent.test.ts`](tests/store-and-agent.test.ts):

| Span / Event | Attribute / Status | Purpose |
| --- | --- | --- |
| `gen_ai.invoke_agent` | `gen_ai.operation.name`, `gen_ai.agent.name`, `gen_ai.request.model`, `gen_ai.conversation.id`, `gen_ai.input.messages`, `gen_ai.output.messages` | Full agent lifecycle per Sentry Node.js manual-instrumentation docs |
| `gen_ai.invoke_agent` (rollups) | `voltlock.mode`, `voltlock.scenario_id`, `voltlock.llm_calls`, `voltlock.tool_calls`, `voltlock.rejected_count`, `voltlock.input_tokens`, `voltlock.output_tokens`, `voltlock.latency_ms` | Custom rollups without duplicating `gen_ai.usage.*` (prevents double-counted tokens) |
| `gen_ai.chat` | Auto-captured by `@sentry/node` v11 `groqIntegration` | Model prompts, completions, tokens, estimated cost — ends strictly before tool execution |
| `gen_ai.execute_tool` | `gen_ai.operation.name`, `gen_ai.tool.name`, `gen_ai.tool.type`, `gen_ai.tool.call.id`, `gen_ai.tool.call.arguments`, `gen_ai.tool.call.result` | Tool arguments and structured JSON results |
| `gen_ai.execute_tool` (domain refusal) | `status: { code: 1, message: "ok" }`, `voltlock.outcome`, `voltlock.rejection_reason`, `voltlock.peak_kw` | Keeps `Tool Errors` focused on real crashes, not working safety checks |
| `gen_ai.execute_tool` (exception) | `status: { code: 2, message: "internal_error" }`, `error.type` | Flags unexpected runtime/DB failures cleanly |

### How the live lock check decides

```mermaid
flowchart LR
    A["2 concurrent users (EV-A, EV-B)"] --> B["Express POST /api/burst"]
    B --> C["withIsolationScope + setConversationId"]
    C --> D["gen_ai.invoke_agent (VoltLockDispatchAgent)"]
    D --> E["gen_ai.chat (Groq qwen/qwen3.8-27b)"]
    E --> F["gen_ai.execute_tool (reserve_charger)"]
    F --> G{"voltlock.mode == v2-atomic-tx?"}
    G -- "No (Unsafe / Serial)" --> H["Autocommit SELECT -> INSERT (190 kW OVERLOAD)"]
    G -- "Yes (Locked)" --> I["BEGIN + pg_advisory_xact_lock(1)"]
    I --> J{"peakKw + kw <= 150?"}
    J -- "Yes (EV-B winner)" --> K["INSERT + COMMIT (140 kW)"]
    J -- "No (EV-A waiter)" --> L["ROLLBACK (status: ok, rejected_capacity_exceeded)"]
    H --> M["Sentry Waterfall + Neon DB + SSE /api/events"]
    K --> M
    L --> M
```

### How the controlled race was produced

Being exact about what is deliberate and what is real:

- **What is deliberate:** `baseline` intentionally omits the advisory lock and any SQL `EXCLUDE` constraint so the TOCTOU check-then-act race reproduces reliably as a controlled experiment. `v1-serial-control` intentionally keeps the unlocked DB path while setting `parallel_tool_calls: false` to test whether single-turn serialization fixes multi-user contention (it does not).
- **What is completely untouched and real:** zero fake `sleep()` calls, zero mocked model replies, zero synthetic Sentry spans. Contention happens over real TLS sockets to Neon PostgreSQL (`us-east-2`), real Groq inference on `qwen/qwen3.8-27b`, and real `@sentry/node` `11.29.0` telemetry ingestion. Every executed trial is recorded verbatim in [`docs/experiment-results.json`](docs/experiment-results.json).

### Why Sentry & how it helped

Flat logs and LLM replies could not catch this bug: both `baseline` and `v1-serial-control` returned HTTP `200 OK`, tool status `ok`, and confident `"booked"` prose while Neon hit `190 / 150 kW`. Sentry Agent Tracing closed that gap with concrete, measurable proof:

| What Sentry feature we used | What it actually proved in VoltLock |
| --- | --- |
| **Unified trace waterfall** (`http.server` → `gen_ai.invoke_agent` → `gen_ai.chat` → `gen_ai.execute_tool` → `pg` `db`) | Showed `v1-serial-control` (`parallel_tool_calls: false`) emitted only one tool call per turn yet **still** raced across concurrent users (`2/2` overloads). In `v2-atomic-tx`, it exposed the exact lock wait: `e401d29b` (`EV-B`) acquired `pg_advisory_xact_lock` in **`240.59ms`** (`COMMIT`), while `86e43b12` (`EV-A`) waited **`528.62ms`**, re-read `140 kW`, and ran `ROLLBACK`. |
| **Concurrent burst parent trace** (`POST /api/burst`, `38d29c1841634c9abe54127850214287`) | Captured both simultaneous `VoltLockDispatchAgent` runs (`3.53s` & `4.27s`) inside one `8.25s`, `64`-span trace (`3,217 + 3,337 = 6,554` tokens). |
| **Manual span status & `voltlock.*` tags** (`code: 1` on domain refusal) | Kept Sentry's `Tool Errors` panel truthful (`0%` false failure rate across `17` `reserve_charger` calls) instead of penalizing safe capacity rejections. |
| **Structured `gen_ai.input.messages` / `gen_ai.output.messages`** | Records full prompt/reply context directly on `gen_ai.invoke_agent` per official Sentry Node.js manual-instrumentation docs, alongside `voltlock.llm_calls`, `voltlock.tool_calls`, and `voltlock.rejected_count`. |
| **AI Agents Dashboard & `Explore → Agents`** | Measured the real cost of safety (`+1.73s` avg latency, `+94` avg tokens / `+2.5%`) and caught the pricing-lookup mismatch (`$0.45 / $3.20` Sentry est. vs. `$0.80 / $4.00` Groq published). |
| **Conversations (`withIsolationScope` + `setConversationId`)** | Replayed multi-turn chat `conv_multiturn_46bf3d` (`7.2K` tokens, `0` errors) without cross-request bleed under `Promise.all`. |
| **Issues (`Sentry.captureException`)** | Automatically surfaced our unpaced Groq Free-tier `429` (`VOLTLOCK-AGENT-1`), which directly drove adding configurable inter-burst pacing (`paceMs`). |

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

### Live distributed burst from the UI (`38d29c18`)

Triggered directly from `/app` in `v2-atomic-tx` mode (`burst_a32df651`, trace `38d29c1841634c9abe54127850214287`):

- Root: `http.server POST /api/burst`, duration **`8.25s`**, **`64` spans**, **`0` issues**.
- Overlapping child agents: `invoke_agent VoltLockDispatchAgent` **`3.53s`** (`816deefd4bcfdb1d`) and **`4.27s`** (`b280e03ced0de4d2`).
- Conversations: `conv_userA_a9378c` (**`3,217`** tokens) + `conv_userB_4ddde7` (**`3,337`** tokens) = **`6,554` tokens**.
- Postgres rows confirmed: `id=75 BUS-41` (`90 kW`, Bay 1) + `id=76 EV-A` (`50 kW`, Bay 2) = **`140 / 150 kW`** (`EV-B` rejected cleanly).

### Real 2-turn multi-turn chat (`Conversations` bonus)

Conversation **`conv_multiturn_46bf3d`** (`v2-atomic-tx` on live Neon Postgres — verified in both Sentry Conversations UI and Neon `public.reservations` rows `71` + `72`):

- **Turn 1 (`bf44ef51b7b6432795e6586428dd5c88`, `3.63s`, `3,263` tokens):** Books `EV-CHAT-1` (`50 kW`, Bay 2, row `id=72`) → `140 / 150 kW`.
- **Turn 2 (`dd363d74634c49c79c49a7b86e1335f6`, `3.43s`, `3,953` tokens):** Rejects `EV-CHAT-2` (`50 kW`, Bay 3, `turn2Rejected: 1`, **span status `ok`**), replies with the exact depot load breakdown (`BUS-41 90 kW + EV-CHAT-1 50 kW = 140 / 150 kW`, `10 kW` headroom). Final invariant check: **`invariantOk: true`, `peak_kw: 140`**.

### Live `pg_advisory_xact_lock` waterfall (verbatim from Sentry UI & CLI)

Initial experiment snapshot in `toufiqfarhanorg/voltlock-agent` (`dashboard/11229733` + `Explore → Agents`, 24h): **`16` agent runs**, **`36` LLM calls**, **`34,931` total tokens**, **`$0.0257` estimated cost**, **`20` tool calls** (`reserve_charger`: `17` calls, `0%` error rate, avg `1.10s`, P95 `2.24s`; `check_depot_load`: `3` calls, `0%` error rate, avg `161.40ms`, P95 `242.64ms`). *(After subsequent live UI bursts, live Sentry UI grew to **`48` LLM calls / `48,047` tokens** on 24h Overview and **`20` runs / `28` tool calls / `$0.036`** on 14d Explore → Agents.)*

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

## How it works

1. `src/domain/invariants.ts` performs an exact half-open interval sweep-line (`[start_min, end_min)`, departures `-kw` sorted before arrivals `+kw`) checking depot cap (`<= 150 kW`), physical bay exclusivity, and per-bay hardware cap.
2. `src/db/store.ts` exposes `reserveCharger(params, mode)` — unlocked autocommit queries for `baseline`/`v1-serial-control`, and a single checked-out `PoolClient` holding `pg_advisory_xact_lock(1::bigint)` with parameterized `set_config` timeouts for `v2-atomic-tx`.
3. `src/agent.ts` wraps each run in `Sentry.withIsolationScope` + `Sentry.setConversationId`, uses `safeParse` on LLM tool args so invalid tool inputs produce clean `rejected_invalid_input` outcomes (status `ok`), and lets `groqIntegration` auto-emit `gen_ai.chat` spans ending strictly before tool execution spans.

### What the operator does

1. Opens [`/app`](https://voltlock-sentry.vercel.app/app) — loads the 11-row full-day schedule (`145 / 150 kW`) and 8 real persisted experiment runs directly from Neon Postgres.
2. Picks a mode in the top bar: **`Unsafe`** (`baseline`), **`Serial`** (`v1-serial-control`), or **`Locked`** (`v2-atomic-tx`).
3. Runs a **single / follow-up turn** (`POST /api/dispatch`, preserves `conversationId` for multi-turn `Conversations`) or clicks **`Run 2-user burst`** (`POST /api/burst`, resets Bay 1 to `90 kW` and fires `EV-A` + `EV-B` via `Promise.all`).
4. Compares the **model's prose reply** directly against **actual Postgres rows**, copies any full 32-char Sentry trace ID with one click, or exports run JSON.

### Dispatch and burst lifecycle

```text
User / Judge (/app) -> POST /api/burst -> seedRace90() -> warmup(2)
                                              |
                            Promise.all([EV-A Bay 2, EV-B Bay 3])
                                              |
                  Sentry.withIsolationScope + setConversationId (per user)
                  gen_ai.invoke_agent VoltLockDispatchAgent
                     |-- gen_ai.chat (groqIntegration -> qwen/qwen3.8-27b)
                     |-- gen_ai.execute_tool (check_depot_load / reserve_charger)
                     |      |-- pg query spans (BEGIN / lock / SELECT / INSERT / COMMIT|ROLLBACK)
                     +-- gen_ai.chat (final user-facing reply)
                                              |
                  checkAllInvariants() -> saveRun() -> broadcastState() (SSE) -> Sentry.flush(2000)
```

### Why `pg_advisory_xact_lock` over Neon pooling

Neon's pooled connection URL (`-pooler`) runs PgBouncer in **transaction pooling** mode, where physical backend Postgres connections can be reassigned between transactions.
- **Session-level locks (`pg_advisory_lock`)** can leak onto pooled backends and cause phantom deadlocks.
- **Transaction-level locks (`pg_advisory_xact_lock(1::bigint)`)** release automatically on `COMMIT` or `ROLLBACK` and stay safely pinned inside one explicit `BEGIN ... COMMIT/ROLLBACK` block.
- Both `lock_timeout` (`2000 ms`) and `statement_timeout` (`5000 ms`) are applied with parameterized `SELECT set_config(..., $1, true)` so timeouts are strictly transaction-local.

### Exact half-open sweep-line invariants

[`src/domain/invariants.ts`](src/domain/invariants.ts) enforces three rules over `[start_min, end_min)` aligned to 5-minute ticks inside `[0, 1440)`:

1. **Depot envelope:** at every timestamp `t`, `sum(active kw at t) <= 150`.
2. **Physical bay exclusivity:** no two reservations share the same `bay_id` across overlapping intervals.
3. **Bay hardware cap:** `0 < kw <= bay.max_kw` (Bays 1–2: `100 kW`, Bays 3–4: `50 kW`).

Departures (`-kw`) are sorted strictly before arrivals (`+kw`) at identical timestamps so back-to-back bookings like `[10:00, 11:00)` and `[11:00, 12:00)` never falsely collide. Zero-length or inverted intervals return `false` from `intervalsOverlap`.

### Real-time Server-Sent Events sync

`GET /api/events` streams `event: state` JSON payloads whenever `POST /api/seed`, `POST /api/seed-day`, `POST /api/dispatch`, or `POST /api/burst` completes, keeping every open `/app` tab synced in real time without polling. On Vercel serverless, the handler sends `retry: 3000` and closes gracefully after `15s` so EventSource auto-reconnects cleanly within function execution limits.

### What happens on rate limits, errors, or invalid tool inputs

- **Invalid LLM tool arguments** (e.g., off-tick timestamp or `kw > 100`): caught by `safeParse` in [`src/agent.ts`](src/agent.ts), returned cleanly to the model as `rejected_invalid_input` (span status `ok`, `voltlock.rejection_reason: rejected_invalid_input`).
- **Capacity or bay conflicts**: returned as structured outcomes (`rejected_capacity_exceeded`, `rejected_bay_occupied`, `rejected_bay_cap_exceeded`, `rejected_bay_not_found`), span status `ok`.
- **Groq HTTP `429` / network / DB exceptions**: caught and marked `internal_error` (`code: 2`), forwarded via `Sentry.captureException`, and surfaced in Sentry Issues (e.g. `VOLTLOCK-AGENT-1`).
- **Request safety:** `Host`/`Origin` allowlist, `64kb` JSON limit, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, bounded conversation memory (`max 50 conversations`, `max 12 messages`), HTML escaping on all UI replies (`escapeHtml` before safe `**bold**` rendering).

## Sentry Agent Tracing in this application

### SDK initialization order

Node.js ESM hooks must register *before* `groq-sdk`, `pg`, or `express` are imported:
- **Local:** `npm start` runs `node --import ./dist/instrument.js dist/server.js`.
- **Vercel serverless:** [`api/index.js`](api/index.js) imports `../dist/instrument.js` on line 1 before importing `../dist/server.js`.

`src/instrument.ts` initializes Sentry with `tracesSampleRate: 1.0` and `dataCollection: { genAI: { inputs: true, outputs: true } }` (synthetic EV fleet prompts only — zero PII).

### Automatic vs. manual span map

| Layer | Instrumented by | Op / Name | Source |
| --- | --- | --- | --- |
| Express HTTP routes | `@sentry/node` v11 auto | `http.server` `POST /api/burst` | [`src/server.ts`](src/server.ts) |
| Agent loop | Manual `Sentry.startSpan` | `gen_ai.invoke_agent` `invoke_agent VoltLockDispatchAgent` | [`src/agent.ts`](src/agent.ts) |
| Groq LLM calls | `groqIntegration` (default in v11) | `gen_ai.chat` `chat qwen/qwen3.8-27b` | [`src/agent.ts`](src/agent.ts) |
| Tool executions | Manual `Sentry.startSpan` | `gen_ai.execute_tool` `execute_tool <name>` | [`src/agent.ts`](src/agent.ts) |
| Postgres queries | `pg` auto-instrumentation | `db` `BEGIN`, `pg_advisory_xact_lock`, `SELECT`, `INSERT`, `COMMIT`/`ROLLBACK` | [`src/db/store.ts`](src/db/store.ts) |

### Isolation scopes and Conversations

Every `runDispatchAgent` invocation wraps execution in `Sentry.withIsolationScope(...)` and calls `Sentry.setConversationId(opts.conversationId)`. Under `Promise.all`, concurrent requests `EV-A` (`conv_userA_*`) and `EV-B` (`conv_userB_*`) never cross-contaminate tags or conversation IDs.

### Domain rejections vs. real Tool Errors

| Outcome | Span status | Appears in Sentry `Tool Errors`? |
| --- | --- | --- |
| `booked` / `read_ok` | `ok` (`code: 1`) | No |
| `rejected_capacity_exceeded` | `ok` (`code: 1`) | No — labeled via `voltlock.rejection_reason` |
| `rejected_bay_occupied` | `ok` (`code: 1`) | No |
| `rejected_bay_cap_exceeded` / `rejected_bay_not_found` / `rejected_invalid_input` | `ok` (`code: 1`) | No |
| Unexpected DB/runtime throw | `internal_error` (`code: 2`) | **Yes** — real crash |

### Where every signal appears in Sentry

- **Dashboards → AI Agents (`dashboard/11229733`)** — Overview, Models (`qwen/qwen3.8-27b`), Tools (`reserve_charger`, `check_depot_load`), latency, tokens, and estimated cost.
- **Explore → Agents (`/explore/agents/`)** — aggregated run counts, tool error rates, and the **`Conversations`** replay view (`conv_multiturn_46bf3d`, `conv_smoke_8ee127d6`).
- **Explore → Traces** — full AI Spans waterfall (`e401d29b`, `86e43b12`, `38d29c18`).
- **Issues (`VOLTLOCK-AGENT-1`)** — unhandled errors captured via `Sentry.captureException`.

### Real rate-limit capture (`VOLTLOCK-AGENT-1`)

During an initial unpaced burst run, Groq's Free tier (`10 RPM`) returned HTTP `429 rate_limit_exceeded` inside `conv_v1-serial-control_t1_5d16_b`. Sentry automatically filed **`VOLTLOCK-AGENT-1`** (`issues/7920537318`, Fatal, `APIError.generate(groq-sdk:error)`). That directly led to adding configurable inter-burst pacing (`EXPERIMENT_PACE_MS` / CLI arg `62000`) outside `Promise.all` in [`scripts/experiment.ts`](scripts/experiment.ts).

### Serverless flush on Vercel

In serverless functions, background telemetry flush timers can be frozen as soon as the HTTP response is sent. On Vercel (`process.env.VERCEL`), [`src/server.ts`](src/server.ts) awaits `Sentry.flush(2000)` before returning from `/api/dispatch` and `/api/burst` so agent, model, tool, and DB spans are delivered reliably.

## Frontend UI

| Surface | Files | Purpose |
| --- | --- | --- |
| Landing (`/`) | [`public/landing.html`](public/landing.html), [`public/landing.css`](public/landing.css) | Dark graphite hero waterfall (`e401d29b` vs. `86e43b12`), mode comparison, *"Why Sentry"* telemetry table & 3-col strip, 5 verified production reference links |
| Console (`/app`) | [`public/index.html`](public/index.html), [`public/styles.css`](public/styles.css), [`public/app.js`](public/app.js) | `Unsafe` / `Serial` / `Locked` toggle + zero-shift hint, SVG load envelope (`08:00–14:00`), Bay 1–4 timeline, `Load full day` / `Reset 90 kW seed`, dispatch + multi-turn chat, `Run 2-user burst`, SSE status (`live=connected`), copyable trace IDs, `Export JSON` |
| Pitch (`/pitch`) | [`public/pitch.html`](public/pitch.html), [`public/pitch.css`](public/pitch.css), [`public/pitch.js`](public/pitch.js) | 9-slide BlockFrame deck (`b-v11` cover → split problem → universal race → *"That's why we built VoltLock"* starred reveal → scenario → 7-step flow → Sentry surfaces → real proof waterfall → close), keyboard arrows/space & dot navigation |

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

## Database, storage, and persistence

Schema in [`src/db/schema.sql`](src/db/schema.sql) (idempotent `CREATE TABLE IF NOT EXISTS`, migrated automatically on startup and safe over Neon pooled connections):

| Table | Purpose |
| --- | --- |
| `depots` | Site capacity (`depot_id=1`, `Northside DC Fast Depot`, `cap_kw=150`) |
| `bays` | 4 charger bays (`Bay 1–2: 100 kW`, `Bay 3–4: 50 kW` — `300 kW` installed) |
| `reservations` | Active half-open bookings (`[start_min, end_min)`, 5-min tick `CHECK` constraints; deliberately **no** `EXCLUDE` constraint so `baseline` and `v1-serial-control` expose real races) |
| `experiment_runs` | Persisted run ledger surviving server restarts (`id`, `kind`, `mode`, `trace_ids[]`, `conversation_ids[]`, `peak_kw_after`, `invariant_ok`, tokens, latency, replies) |

`FULL_DAY_SCHEDULE` in [`src/db/store.ts`](src/db/store.ts) seeds 11 valid sessions (`08:00–14:00`, peak `145 / 150 kW`) while keeping `[10:00, 11:00)` strictly at `BUS-41 (90 kW)` so clicking **`Run 2-user burst`** immediately reproduces the race.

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
| `PORT` | HTTP port (`4040`, local only) |
| `EXPERIMENT_PACE_MS` | Optional inter-burst delay in `scripts/experiment.ts` (`62000` recommended for Groq Free tier) |

## Example run

Committed verbatim raw output for all 3 modes (2 concurrent bursts each) plus the 2-turn `Conversations` run:

- Raw JSON: [`docs/experiment-results.json`](docs/experiment-results.json)
- `v2-atomic-tx` winner (`EV-B`, Bay 3): `e401d29b4969481a887c7ab6dc34a29e` (`240.59ms` lock → `COMMIT`)
- `v2-atomic-tx` loser (`EV-A`, Bay 2): `86e43b1272de4ac0a3e55af35b213c1c` (`528.62ms` lock wait → `ROLLBACK`, `status: ok`)
- Live UI burst (`POST /api/burst`): `38d29c1841634c9abe54127850214287` (`8.25s`, `64` spans, `6,554` tokens)
- Multi-turn chat: `conv_multiturn_46bf3d` (`7,216` tokens, Turn 1 booked `EV-CHAT-1`, Turn 2 cleanly refused `EV-CHAT-2`)

## Testing & verification

| Suite / Check | Command | Latest Verified Result |
| --- | --- | --- |
| TypeScript strict check | `npm run typecheck` | **PASS** (`0` errors) |
| Production build | `npm run build` | **PASS** (`0` errors) |
| Offline unit tests (Vitest) | `npm test` | **PASS** (`10 / 10` passed: 5 invariant tests + 5 store locking / schedule / Sentry span-status tests) |
| Direct Neon DB concurrency | `npm run db:check` | **PASS** (`baseline`: `10/10` overload at `190 kW`; `v2-atomic-tx`: `0/10` overload at `140 kW`; valid single booking succeeds) |
| Copy lint (`tasteskill`) | `copy-lint.mjs` on `/`, `/app`, `/pitch` | **PASS** (`0 FAIL, 0 WARN` across all 3 pages) |
| Secret hygiene scan | `git grep` + `.gitignore` check | **PASS** (`0` real secrets leaked; `.env`, `.env.local`, `.vercel/`, `.100x/`, `.taste-skill/` ignored) |
| Live Chrome E2E (`1440×900` & `390×844`) | Visual + DOM + network audit | **PASS** (`0` console errors, `0` failed requests, `/favicon.ico` `204`, zero logos/favicons, `live=connected`) |
| Live Vercel production | `https://voltlock-sentry.vercel.app` | **PASS** (`/`, `/app`, `/pitch`, `/api/health`, `/api/state` all `200`; `/favicon.ico` `204`) |

## Production deployment (Vercel)

**Deployed on Vercel (`toufiqfarhans-projects/voltlock-sentry`):**

| Surface | Production URL |
| --- | --- |
| Landing | https://voltlock-sentry.vercel.app/ |
| Live console | https://voltlock-sentry.vercel.app/app |
| Pitch deck (9 slides) | https://voltlock-sentry.vercel.app/pitch |
| Health check | https://voltlock-sentry.vercel.app/api/health |
| Live state API | https://voltlock-sentry.vercel.app/api/state |

Key serverless configuration:
- [`vercel.json`](vercel.json) runs `npm run build`, bundles `{dist/**,src/db/schema.sql,public/**}`, sets `maxDuration: 60` for concurrent Groq + Neon calls, and serves `/favicon.ico` as `204`.
- [`api/index.js`](api/index.js) imports `../dist/instrument.js` first so Sentry ESM hooks register before Express, `pg`, and `groq-sdk`.
- [`src/server.ts`](src/server.ts) skips `app.listen()` on Vercel (`process.env.VERCEL`), lazily initializes Neon Postgres once per warm instance (`ensureReady()`), re-reads `experiment_runs` from Postgres on `/api/state`, calls `Sentry.flush(2000)` before returning from dispatch/burst routes, and exports `default app`.
- All 7 environment variables are stored as encrypted **Hidden Secrets** on Vercel Production.

## Production references

All external links below returned HTTP `200`:

- [Open Charge Alliance: OCPP 2.0.1 Smart Charging](https://openchargealliance.org/protocols/open-charge-point-protocol/) — shared site power limits and composite charging schedules across commercial EV depots.
- [MITRE CWE-367: Time-of-check Time-of-use (TOCTOU) Race Condition](https://cwe.mitre.org/data/definitions/367.html) — the check-then-act race amplified when an LLM sits between read and write tools.
- [PostgreSQL Official Docs: Explicit & Advisory Locking](https://www.postgresql.org/docs/current/explicit-locking.html) — transaction-scoped locks (`pg_advisory_xact_lock`) release automatically on `COMMIT` / `ROLLBACK`.
- [PostgreSQL Official Docs: Transaction Isolation](https://www.postgresql.org/docs/current/transaction-iso.html) — why default `READ COMMITTED` allows concurrent read-modify-write anomalies without locking.
- [Neon Docs: PgBouncer Connection Pooling](https://neon.com/docs/connect/connection-pooling) — why transaction pooling requires transaction-scoped primitives instead of session-level locks.
- [PgBouncer Official Docs: Feature Compatibility Matrix](https://www.pgbouncer.org/features.html) — why session-level advisory locks are incompatible with transaction pooling.
- [OpenTelemetry: Semantic Conventions for Generative AI](https://opentelemetry.io/docs/specs/semconv/gen-ai/) — the `gen_ai.*` span attribute standard powering Sentry Agent Tracing.
- [Sentry Docs: Agent Tracing Overview](https://docs.sentry.io/concepts/key-terms/agent-tracing/) — how agent runs, LLM calls, tool spans, and token usage connect in one waterfall.
- [Sentry Docs: Getting Started with Agent Tracing](https://docs.sentry.io/product/agents/getting-started/) — configuring AI Agents Dashboards, AI Spans, and Conversations.
- [Sentry Docs: Agent Tracing for Node.js](https://docs.sentry.io/platforms/javascript/guides/node/agent-tracing/) — `@sentry/node` instrumentation, `gen_ai` attributes, and multi-turn `Conversations`.
- [Sentry Docs: Node.js Manual Instrumentation](https://docs.sentry.io/platforms/javascript/guides/node/agent-tracing/manual-instrumentation/) — `gen_ai.invoke_agent`, `gen_ai.input.messages`, `gen_ai.output.messages`, and `gen_ai.execute_tool`.
- [Groq Docs: Rate Limits](https://console.groq.com/docs/rate-limits) — RPM / RPD / TPM caps behind `VOLTLOCK-AGENT-1` and `62s` inter-burst pacing.

## Honesty: limitations and caveats

- **Developer plan = 1 Sentry user:** Judges cannot log into the Sentry org UI; annotated screenshots in [`docs/screenshots/`](docs/screenshots/) and exported span trees carry the proof.
- **Controlled baseline:** `baseline` is deliberately unlocked to make the race measurable.
- **Groq Free-tier caps & `VOLTLOCK-AGENT-1`:** Observed `10 RPM / 100 RPD / 8,000 TPM` capped full-stack LLM bursts at `2` per mode in this run (with `10` trials/mode measured directly at the Neon Postgres layer). An initial unpaced run hit HTTP `429` and created unresolved issue `VOLTLOCK-AGENT-1` (`conv_v1-serial-control_t1_5d16_b`).
- **Process-level Sentry environment tag:** Because `Sentry.init({ environment })` runs once per process, `voltlock.mode` (tag + span attribute) is the authoritative mode selector on concurrent experiment traces.
- **Preview model:** `qwen/qwen3.8-27b` is a Preview model on Groq; re-check availability before reproducing later.
- **Extra Neon services:** Only Neon **Postgres** (`DATABASE_URL`) is wired into VoltLock to keep the challenge submission minimal and login-free for judges.
- **Known minor UI polish items:** On `/app`, long bay summaries (`BUS-18 (95 kW)`, `SHUTTLE-2 (50 kW)`) wrap before `kW)`, and markdown pipe tables in stored `conv_multiturn_46bf3d` replies render as plain text inside the scrollable reply box.

## Repository layout

```text
api/
  index.js                   Vercel serverless entry (loads dist/instrument.js first)
src/
  instrument.ts              Sentry SDK init (loaded via node --import / api/index.js)
  config.ts                  Zod-validated env config and constants
  agent.ts                   Single dispatch agent (check_depot_load, reserve_charger)
  server.ts                  Express 5 API, SSE stream, static routes (/, /app, /pitch), Vercel export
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
  landing.html / landing.css Dark graphite landing page (Host Grotesk + JetBrains Mono)
  index.html / styles.css / app.js  Real-time SSE console (/app — no logo, no favicon)
  pitch.html / pitch.css / pitch.js 9-slide BlockFrame pitch deck (/pitch)
docs/
  SPEC.md                    Reduced-scope specification
  DEMO.md                    Narrated demo video script + exact M:SS recording table
  SUBMISSION.md              Published DEV challenge submission markdown
  experiment-results.json    Raw measured experiment JSON
  screenshots/               13 verified Sentry, Neon, and VoltLock PNG captures
vercel.json                  Vercel serverless routing, maxDuration, and 204 favicon rule
.env.example                 Template (copy to .env — never commit .env)
LICENSE                      MIT License
```

## License

MIT — see [`LICENSE`](LICENSE).
