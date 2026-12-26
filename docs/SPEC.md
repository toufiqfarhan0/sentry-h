# VoltLock — Reduced-Scope Specification

## 1. Purpose
VoltLock is a controlled, reproducible experiment for the **Sentry Agent Tracing Challenge** demonstrating how concurrent AI dispatch requests violate a shared 150 kW EV fast-charging depot limit under unlocked read-modify-write — even when `parallel_tool_calls: false` — and how a PostgreSQL advisory-lock transaction fixes it with honest, non-crashing Sentry telemetry.

## 2. Scope (Deliberately Minimal)
- **Agent:** One agent (`VoltLockDispatchAgent`) using `groq-sdk` + `qwen/qwen3.8-27b` (`reasoning_effort: "none"`).
- **Tools:** `check_depot_load(start_min, end_min)` and `reserve_charger(bay_id, vehicle_id, start_min, end_min, kw)`.
- **Modes / Sentry Environments:** `baseline` (deliberately unsafe unlocked control), `v1-serial-control` (`parallel_tool_calls: false`), `v2-atomic-tx` (`pg_advisory_xact_lock(1::bigint)` + transaction-local `set_config` timeouts).
- **Database:** Neon PostgreSQL (`pg`, `pool.max = 4`, pre-warmed `>= 2` connections).
- **Observability:** `@sentry/node` `11.29.0` (`groqIntegration` auto-enabled, `pg` auto-instrumented, `withIsolationScope` + `setConversationId`).

## 3. Topology & Seed
- Depot `1`: `cap_kw = 150`
- Bays: `1` (`100 kW`), `2` (`100 kW`), `3` (`50 kW`), `4` (`50 kW`) — `300 kW` installed behind one `150 kW` limit
- Race seed: `BUS-41` (`90 kW`, Bay 1, `[10:00, 11:00)` = `[600, 660)`) leaving `60 kW` headroom
- Competing burst: `EV-A` (`50 kW`, Bay 2) and `EV-B` (`50 kW`, Bay 3) simultaneously over `[600, 660)`

## 4. Invariants (`src/domain/invariants.ts`)
Half-open intervals `[start_min, end_min)` on 5-minute ticks over `[0, 1440)`. Sweep-line sorts departures (`-kw`) strictly before arrivals (`+kw`) at identical timestamps so adjacent intervals never collide.
1. **Depot envelope:** `∀t: sum(active kw at t) <= 150`
2. **Bay exclusivity:** no two reservations share the same `bay_id` during overlapping intervals
3. **Bay hardware cap:** `0 < kw <= bay.max_kw`
4. **Zero/inverted intervals:** `intervalsOverlap` returns `false` when `aStart >= aEnd || bStart >= bEnd`

## 5. Telemetry Contract
- `gen_ai.invoke_agent` / `gen_ai.execute_tool` set `gen_ai.operation.name`, `gen_ai.tool.name`, `gen_ai.tool.type: "function"`, `gen_ai.tool.call.id`, `gen_ai.tool.call.arguments`, `gen_ai.tool.call.result`.
- `gen_ai.chat` spans end strictly before tool spans start.
- **Working safety rejections** (`rejected_capacity_exceeded`, `rejected_bay_occupied`, `rejected_invalid_input`, `rejected_bay_cap_exceeded`, `rejected_bay_not_found`) keep span status **`ok`** (`code: 1`) and attach `voltlock.outcome` + `voltlock.rejection_reason`. Only unexpected exceptions mark `internal_error` (`code: 2`).
