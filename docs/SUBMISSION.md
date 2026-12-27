---
title: "VoltLock: Tracing Concurrent 50 kW EV Charger Bookings with Sentry Agent Tracing"
published: false
tags: devchallenge, sentrychallenge
---

*This is a submission for the [Sentry Agent Tracing Challenge](https://dev.to/challenges/sentry-2026-12-02)*

## What I Built
VoltLock is a minimal TypeScript / Node.js 22 EV fast-charging depot dispatcher managing a 150 kW site cap across four bays (Bay 1–2: 100 kW, Bay 3–4: 50 kW). It runs a single MIT-licensed agent loop (`VoltLockDispatchAgent`) on Groq's open-weight `qwen/qwen3.8-27b` model (`reasoning_effort: "none"`) with two tools (`check_depot_load`, `reserve_charger`), Neon PostgreSQL, and a real-time Server-Sent Events (`/api/events`) console with plain-English mode labels (`Unsafe` / `Serial` / `Locked`), copyable trace IDs, and JSON export.

This addresses a real production class of failure: shared-capacity EV depots (modeled in [OCPP 2.0.1 Smart Charging](https://openchargealliance.org/protocols/open-charge-point-protocol/)) combined with AI-agent TOCTOU check-then-act races over [Neon transaction-pooled Postgres](https://neon.com/docs/connect/connection-pooling), fixed with [PostgreSQL transaction-scoped advisory locks](https://www.postgresql.org/docs/current/explicit-locking.html). It is a **controlled experiment**: `baseline` is deliberately unsafe (unlocked autocommit read-modify-write) so we can compare it directly against `v1-serial-control` (`parallel_tool_calls: false`) and `v2-atomic-tx` (`pg_advisory_xact_lock(1::bigint)` + parameterized `set_config` timeouts).

## Demo
<!-- PENDING: embed final narrated walkthrough video URL (audio ready at 6:22 in docs/DEMO.md) -->
- **Live production app:** https://voltlock-sentry.vercel.app (zero login required for judges)
  - Landing page: https://voltlock-sentry.vercel.app/
  - Live console: https://voltlock-sentry.vercel.app/app
  - 9-slide BlockFrame pitch deck: https://voltlock-sentry.vercel.app/pitch

*(Note: Sentry's free Developer plan includes 1 user, so annotated Sentry screenshots are embedded below and all runs are reproducible locally via `.env.example`.)*

## Code
Public repository: https://github.com/toufiqfarhan0/sentry-h (MIT License — `src/`, `scripts/`, `tests/`, `public/`, `docs/`).

## How I Traced My Agent with Sentry
- SDK: `@sentry/node` `11.29.0` initialized before app imports (`node --import ./dist/instrument.js dist/server.js`).
- `groqIntegration` is enabled by default in v11 and auto-records `gen_ai.chat` spans (prompts, completions, tokens, estimated cost) for `qwen/qwen3.8-27b`; `pg` auto-records nested `db` query spans inside each tool call.
- Manual `gen_ai.invoke_agent` and `gen_ai.execute_tool` spans set `gen_ai.operation.name`, `gen_ai.request.model`, `gen_ai.input.messages`, `gen_ai.output.messages`, `gen_ai.tool.name`, `gen_ai.tool.type`, `gen_ai.tool.call.id`, `gen_ai.tool.call.arguments`, and `gen_ai.tool.call.result` (following Sentry's official Node.js manual-instrumentation guide), plus `voltlock.*` rollup attributes (`llm_calls`, `tool_calls`, `rejected_count`, `latency_ms`) without duplicating `gen_ai.usage.*` token counts.
- Every run runs inside `Sentry.withIsolationScope` with `Sentry.setConversationId(...)` so `Explore → Agents → Conversations` replays each chat cleanly without cross-request bleed.
- **Important telemetry design:** Correct booking rejections in `v2-atomic-tx` keep span status `ok` (`code: 1`) and attach `voltlock.outcome`, `voltlock.rejection_reason`, and `voltlock.peak_kw`, so Sentry's `Tool Errors` panel reflects real crashes rather than penalizing working safety checks.

### Why Sentry mattered here
Flat logs and model replies lied by omission: both `baseline` and `v1-serial-control` returned `200 OK` and `"booked"` prose while Neon hit `190 / 150 kW`. Sentry was the one layer connecting Express (`http.server`), Groq (`gen_ai.chat`), tool calls (`gen_ai.execute_tool`), and Neon Postgres (`pg` `db` spans) in one waterfall — proving `parallel_tool_calls: false` failed under concurrent users, revealing the exact **`240.59ms` vs. `528.62ms`** `pg_advisory_xact_lock` contention, quantifying the **`+1.73s / +94 token`** safety cost, catching the **`$0.45/$3.20` vs. `$0.80/$4.00`** pricing estimate discrepancy, and flagging our initial unpaced Groq `429` as issue **`VOLTLOCK-AGENT-1`**.

## What the Traces Showed

### 1. How the agent performs (latency, tokens, cost)
From `docs/experiment-results.json` (real Neon Postgres + Groq `qwen/qwen3.8-27b` + `@sentry/node` `11.29.0`, 2 concurrent-user bursts per mode to fit Groq Free-tier `10 RPM / 100 RPD` limits):

| Mode | Trials | Overloads (`> 150 kW`) | Valid (`<= 150 kW`) | Rejections | Avg tokens | Avg latency |
| --- | --- | --- | --- | --- | --- | --- |
| `baseline` | 2 | **2 / 2** (`190 kW`) | 0 / 2 | 0 | 3,774 | 1,938 ms |
| `v1-serial-control` | 2 | **2 / 2** (`190 kW`) | 0 / 2 | 0 | 3,774 | 1,880 ms |
| `v2-atomic-tx` | 2 | **0 / 2** (`140 kW`) | **2 / 2** | 2 | 3,868 | 3,672 ms |

Direct 10-trial DB-layer proof (`npm run db:check`): `baseline` overloaded **10/10** times (`190 kW`), `v2-atomic-tx` overloaded **0/10** times (`140 kW`, `10` clean rejections), and a valid single booking succeeded (`booked`, `140 kW`).

24h Sentry aggregates (`toufiqfarhanorg/voltlock-agent`, `Dashboards → AI Agents` / `Explore → Agents`): **`16` agent runs**, **`36` LLM calls**, **`34,931` total tokens**, **`$0.0257` estimated cost**, **`20` tool calls** (`reserve_charger`: `17` calls, `0%` failure rate, avg `1.10s`, P95 `2.24s`; `check_depot_load`: `3` calls, `0%` failure rate, avg `161.40ms`, P95 `242.64ms`).

### 2. What went wrong
With `BUS-41` pre-seeded at `90 kW` (`[10:00, 11:00)`), two simultaneous `50 kW` requests (`EV-A` Bay 2 + `EV-B` Bay 3) both read `90 kW` over real async Neon socket I/O, both passed `90 + 50 <= 150`, and both inserted — pushing the depot to **`190 kW > 150 kW`**. Crucially, **`v1-serial-control` (`parallel_tool_calls: false`) still overloaded 2/2 times** because turning off parallel tool calls only serializes one model turn, not two concurrent users.

### 3. How you fixed it
`v2-atomic-tx` checks out a single `pg.PoolClient`, runs `BEGIN` → parameterized `set_config` timeouts → `pg_advisory_xact_lock(1::bigint)` → load check → `INSERT`/`COMMIT` or `ROLLBACK`. In the live Sentry waterfall, the winner **`e401d29b4969481a887c7ab6dc34a29e` (`EV-B`, Bay 3)** acquired the advisory lock in **`240.59 ms`** and ran `COMMIT` (`241.37 ms`), while the loser **`86e43b1272de4ac0a3e55af35b213c1c` (`EV-A`, Bay 2)** waited **`528.62 ms`**, read the updated `140 kW` load, and executed `ROLLBACK` (`245.36 ms`, `status: ok`). That safety cost **`+1.73s` avg latency** and **`+94` avg tokens (`+2.5%`)**.

*(Note: Both traces show `environment: baseline` in the header because the runner initialized Sentry once per process; the per-request tag `voltlock.mode` accurately records `v2-atomic-tx`.)*

## Traces and Screenshots

![Sentry AI Agents Overview dashboard](https://raw.githubusercontent.com/toufiqfarhan0/sentry-h/main/docs/screenshots/sentry-ai-agents-dashboard.png)

![Sentry Explore Agents](https://raw.githubusercontent.com/toufiqfarhan0/sentry-h/main/docs/screenshots/sentry-explore-agents.png)

**Winner trace `e401d29b4969481a887c7ab6dc34a29e` (`EV-B`, Bay 3 — `240.59ms` lock → `COMMIT`, `3.28s`):**
![Sentry winner trace e401d29b](https://raw.githubusercontent.com/toufiqfarhan0/sentry-h/main/docs/screenshots/sentry-trace-winner-e401d29b.png)

**Loser trace `86e43b1272de4ac0a3e55af35b213c1c` (`EV-A`, Bay 2 — `528.62ms` lock wait → `ROLLBACK`, `status: ok`, `3.52s`):**
![Sentry loser trace 86e43b12](https://raw.githubusercontent.com/toufiqfarhan0/sentry-h/main/docs/screenshots/sentry-trace-loser-86e43b12.png)

**Conversations bonus (`conv_multiturn_46bf3d` — 2 turns, `7.2K` tokens, `0` errors):**
![Sentry Conversations multi-turn](https://raw.githubusercontent.com/toufiqfarhan0/sentry-h/main/docs/screenshots/sentry-conversation-multiturn.png)

**Neon Postgres `public.reservations` confirming `BUS-41` (`90 kW`) + `EV-CHAT-1` (`50 kW`) = `140 kW`:**
![Neon Postgres reservations](https://raw.githubusercontent.com/toufiqfarhan0/sentry-h/main/docs/screenshots/neon-reservations.png)

**VoltLock UI (`/`, `/app`, `/pitch`):**
![VoltLock landing page](https://raw.githubusercontent.com/toufiqfarhan0/sentry-h/main/docs/screenshots/voltlock-landing.png)
![VoltLock live console](https://raw.githubusercontent.com/toufiqfarhan0/sentry-h/main/docs/screenshots/voltlock-app.png)

## Bonus
- **Conversations:** `conv_smoke_8ee127d6` (`3` turns, `2` tools, `3,207` tokens, `$0.00232865`) and `conv_multiturn_46bf3d` (Turn 1 booked `EV-CHAT-1` row `72`, Turn 2 cleanly rejected `EV-CHAT-2` with exact load table and `finalPeakKw: 140`).
- **Sentry cost-lookup surprise:** On `a156f94947216530` (`1,212` in / `101` out), Sentry estimated `$0.0005454` input / `$0.0003232` output (implied **`$0.45 / $3.20` per 1M**) versus Groq's published **`$0.80 / $4.00` per 1M**.
- **Domain rejections vs. tool errors:** Keeping expected rejections at span status `ok` prevented `Tool Errors` from making the safe version look worse than the unsafe baseline (`0%` across `17` `reserve_charger` calls).
- **Real rate-limit capture:** An initial unpaced run hit Groq's Free-tier `10 RPM` cap and surfaced cleanly in Sentry Issues as **`VOLTLOCK-AGENT-1`** (`issues/7920537318`, HTTP `429 rate_limit_exceeded` inside `conv_v1-serial-control_t1_5d16_b`). Adding `62s` inter-burst pacing outside `Promise.all` resolved it.
