import { Groq } from "groq-sdk";
import type {
  ChatCompletion,
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from "groq-sdk/resources/chat/completions.js";
import { z } from "zod";
import type { VoltLockMode } from "./config.js";
import type { DepotStore } from "./db/store.js";
import { Sentry } from "./instrument.js";

const CheckLoadArgsSchema = z
  .object({
    start_min: z.number().int().min(0).max(1435).refine((v) => v % 5 === 0, "must align to 5-minute ticks"),
    end_min: z.number().int().min(5).max(1440).refine((v) => v % 5 === 0, "must align to 5-minute ticks"),
  })
  .refine((v) => v.end_min > v.start_min, "end_min must be greater than start_min");

const ReserveArgsSchema = z
  .object({
    bay_id: z.number().int().min(1).max(4),
    vehicle_id: z.string().trim().min(1).max(64),
    start_min: z.number().int().min(0).max(1435).refine((v) => v % 5 === 0, "must align to 5-minute ticks"),
    end_min: z.number().int().min(5).max(1440).refine((v) => v % 5 === 0, "must align to 5-minute ticks"),
    kw: z.number().int().min(1).max(100),
  })
  .refine((v) => v.end_min > v.start_min, "end_min must be greater than start_min");

export const VOLTLOCK_TOOLS: ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: "check_depot_load",
      description: "Check peak kW load, remaining headroom, and existing reservations for a half-open window [start_min, end_min).",
      parameters: {
        type: "object",
        properties: {
          start_min: { type: "integer", description: "Minutes since midnight, 5-min tick (e.g. 600 = 10:00)." },
          end_min: { type: "integer", description: "End minutes since midnight, 5-min tick (e.g. 660 = 11:00)." },
        },
        required: ["start_min", "end_min"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "reserve_charger",
      description: "Reserve an EV fast-charger bay for [start_min, end_min) at kw. Returns outcome 'booked' or a structured rejection.",
      parameters: {
        type: "object",
        properties: {
          bay_id: { type: "integer", description: "Bay number 1-4 (1-2 max 100 kW, 3-4 max 50 kW)." },
          vehicle_id: { type: "string", description: "Vehicle identifier, e.g. EV-A." },
          start_min: { type: "integer", description: "Minutes since midnight, 5-min tick (600 = 10:00)." },
          end_min: { type: "integer", description: "End minutes since midnight, 5-min tick (660 = 11:00)." },
          kw: { type: "integer", description: "Requested charging power in kW." },
        },
        required: ["bay_id", "vehicle_id", "start_min", "end_min", "kw"],
      },
    },
  },
];

export interface AgentRunResult {
  readonly conversationId: string;
  readonly traceId: string | null;
  readonly finalReply: string;
  readonly mode: VoltLockMode;
  readonly llmCalls: number;
  readonly toolCalls: number;
  readonly rejectedCount: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly latencyMs: number;
}

export interface RunAgentOptions {
  readonly groqApiKey: string;
  readonly model: string;
  readonly mode: VoltLockMode;
  readonly conversationId: string;
  readonly scenarioId?: string;
  readonly userPrompt: string;
  readonly history?: readonly ChatCompletionMessageParam[];
  readonly maxSteps?: number;
  readonly store?: DepotStore;
  readonly dryRunReadOnly?: boolean;
}

const SYSTEM_PROMPT = [
  "You are VoltLock, an EV fast-charging depot dispatcher managing a 150 kW site cap across 4 bays.",
  "Bay 1 and Bay 2 support up to 100 kW; Bay 3 and Bay 4 support up to 50 kW.",
  "Use check_depot_load to inspect the window and reserve_charger to book chargers.",
  "Never exceed the 150 kW combined load across overlapping windows.",
  "If a booking returns a rejected outcome, report it clearly — do not claim it succeeded.",
].join(" ");

export async function runDispatchAgent(opts: RunAgentOptions): Promise<AgentRunResult> {
  const startMs = Date.now();
  const groq = new Groq({ apiKey: opts.groqApiKey });
  const maxSteps = opts.maxSteps ?? 4;
  const parallelToolCalls = opts.mode !== "v1-serial-control";

  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: SYSTEM_PROMPT },
    ...(opts.history ?? []),
    { role: "user", content: opts.userPrompt },
  ];

  let llmCalls = 0;
  let toolCalls = 0;
  let rejectedCount = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let finalReply = "";
  let traceId: string | null = null;

  await Sentry.withIsolationScope(async () => {
    Sentry.setConversationId(opts.conversationId);
    Sentry.setTag("voltlock.mode", opts.mode);
    if (opts.scenarioId) {
      Sentry.setTag("voltlock.scenario_id", opts.scenarioId);
    }

    await Sentry.startSpan(
      {
        op: "gen_ai.invoke_agent",
        name: "invoke_agent VoltLockDispatchAgent",
        attributes: {
          "gen_ai.operation.name": "invoke_agent",
          "gen_ai.agent.name": "VoltLockDispatchAgent",
          "gen_ai.request.model": opts.model,
          "gen_ai.conversation.id": opts.conversationId,
          "gen_ai.input.messages": JSON.stringify([
            { role: "user", parts: [{ type: "text", content: opts.userPrompt }] },
          ]),
          "voltlock.mode": opts.mode,
          ...(opts.scenarioId ? { "voltlock.scenario_id": opts.scenarioId } : {}),
        },
      },
      async (agentSpan) => {
        traceId = agentSpan.spanContext().traceId;

        for (let step = 0; step < maxSteps; step++) {
          // groqIntegration auto-instruments this chat.completions.create() as a gen_ai.chat span
          // that ends cleanly BEFORE any tool span starts below.
          const completion = (await groq.chat.completions.create({
            model: opts.model,
            messages,
            tools: VOLTLOCK_TOOLS,
            tool_choice: "auto",
            parallel_tool_calls: parallelToolCalls,
            temperature: 0,
            max_tokens: 512,
            stream: false,
            // Verified valid Groq enum for qwen/qwen3.8-27b ('none' | 'default' | 'low' | 'medium' | 'high').
            reasoning_effort: "none",
          } as Parameters<typeof groq.chat.completions.create>[0])) as ChatCompletion;

          llmCalls += 1;
          inputTokens += completion.usage?.prompt_tokens ?? 0;
          outputTokens += completion.usage?.completion_tokens ?? 0;

          const msg = completion.choices[0]?.message;
          if (!msg) {
            finalReply = "No message returned by model.";
            break;
          }

          messages.push({
            role: "assistant",
            content: msg.content ?? null,
            ...(msg.tool_calls ? { tool_calls: msg.tool_calls } : {}),
          });

          const calls = msg.tool_calls ?? [];
          if (calls.length === 0) {
            finalReply = msg.content ?? "";
            break;
          }

          const executeOne = async (call: (typeof calls)[number]) => {
            toolCalls += 1;
            const toolName = call.function.name;
            const rawArgs = call.function.arguments ?? "{}";

            return Sentry.startSpan(
              {
                op: "gen_ai.execute_tool",
                name: `execute_tool ${toolName}`,
                attributes: {
                  "gen_ai.operation.name": "execute_tool",
                  "gen_ai.tool.name": toolName,
                  "gen_ai.tool.type": "function",
                  "gen_ai.tool.call.id": call.id,
                  "gen_ai.tool.call.arguments": rawArgs,
                  "voltlock.mode": opts.mode,
                },
              },
              async (toolSpan) => {
                try {
                  const parsed = JSON.parse(rawArgs) as unknown;
                  let resultObj: unknown;

                  if (toolName === "check_depot_load") {
                    const parsedLoad = CheckLoadArgsSchema.safeParse(parsed);
                    if (!parsedLoad.success) {
                      rejectedCount += 1;
                      resultObj = {
                        ok: false,
                        outcome: "rejected_invalid_input",
                        message: parsedLoad.error.issues.map((i) => i.message).join("; "),
                      };
                      toolSpan.setStatus({ code: 1, message: "ok" });
                      toolSpan.setAttribute("voltlock.outcome", "rejected_invalid_input");
                      toolSpan.setAttribute("voltlock.rejection_reason", "rejected_invalid_input");
                    } else {
                      const args = parsedLoad.data;
                      resultObj = opts.store
                        ? await opts.store.checkDepotLoad(args.start_min, args.end_min)
                        : {
                            peak_kw: 90,
                            limit_kw: 150,
                            headroom_kw: 60,
                            note: "smoke-test snapshot (no DATABASE_URL set)",
                            reservations: [{ bay_id: 1, vehicle_id: "BUS-41", start_min: 600, end_min: 660, kw: 90 }],
                          };
                      toolSpan.setAttribute("voltlock.outcome", "read_ok");
                    }
                  } else if (toolName === "reserve_charger") {
                    const parsedReserve = ReserveArgsSchema.safeParse(parsed);
                    if (!parsedReserve.success) {
                      rejectedCount += 1;
                      resultObj = {
                        ok: false,
                        outcome: "rejected_invalid_input",
                        message: parsedReserve.error.issues.map((i) => i.message).join("; "),
                        peak_kw: 0,
                        limit_kw: 150,
                        conflicting_ids: [],
                      };
                      toolSpan.setStatus({ code: 1, message: "ok" });
                      toolSpan.setAttribute("voltlock.outcome", "rejected_invalid_input");
                      toolSpan.setAttribute("voltlock.rejection_reason", "rejected_invalid_input");
                    } else {
                      const args = parsedReserve.data;
                      const outcome =
                        opts.store && !opts.dryRunReadOnly
                          ? await opts.store.reserveCharger(args, opts.mode)
                          : {
                              ok: true as const,
                              outcome: "booked" as const,
                              note: "smoke-test stub (no DATABASE_URL set)",
                              reservation: { id: 0, depot_id: 1, ...args, created_at: new Date().toISOString() },
                              peak_kw_after: 90 + args.kw,
                              limit_kw: 150,
                            };
                      resultObj = outcome;
                      toolSpan.setAttribute("voltlock.outcome", outcome.outcome);
                      if (!outcome.ok) {
                        rejectedCount += 1;
                        // Rule #7: A correct rejection is NOT a crash — keep span status OK
                        // and label it clearly with voltlock.rejection_reason so Sentry's
                        // Tool Errors chart does not make v2-atomic-tx look worse than baseline.
                        toolSpan.setStatus({ code: 1, message: "ok" });
                        toolSpan.setAttribute("voltlock.rejection_reason", outcome.outcome);
                        toolSpan.setAttribute("voltlock.peak_kw", outcome.peak_kw);
                      }
                    }
                  } else {
                    throw new Error(`Unknown tool: ${toolName}`);
                  }

                  const resultJson = JSON.stringify(resultObj);
                  toolSpan.setAttribute("gen_ai.tool.call.result", resultJson);
                  return { tool_call_id: call.id, content: resultJson };
                } catch (err) {
                  // Only real unexpected crashes/errors mark span status as ERROR.
                  toolSpan.setStatus({ code: 2, message: "internal_error" });
                  toolSpan.setAttribute("error.type", err instanceof Error ? err.name : "ToolExecutionError");
                  const errPayload = JSON.stringify({
                    ok: false,
                    outcome: "unexpected_error",
                    message: err instanceof Error ? err.message : String(err),
                  });
                  toolSpan.setAttribute("gen_ai.tool.call.result", errPayload);
                  return { tool_call_id: call.id, content: errPayload };
                }
              }
            );
          };

          const toolResults =
            opts.mode === "v1-serial-control"
              ? await (async () => {
                  const out = [];
                  for (const c of calls) out.push(await executeOne(c));
                  return out;
                })()
              : await Promise.all(calls.map(executeOne));

          for (const tr of toolResults) {
            messages.push({
              role: "tool",
              tool_call_id: tr.tool_call_id,
              content: tr.content,
            });
          }
        }
        if (!finalReply) {
          finalReply = `Agent stopped after ${maxSteps} steps without a final text reply.`;
        }
        // Record VoltLock rollups on the agent span without duplicating gen_ai.usage.*
        // (groqIntegration already emits token counts on each gen_ai.chat span).
        agentSpan.setAttribute(
          "gen_ai.output.messages",
          JSON.stringify([{ role: "assistant", parts: [{ type: "text", content: finalReply }] }])
        );
        agentSpan.setAttribute("voltlock.llm_calls", llmCalls);
        agentSpan.setAttribute("voltlock.tool_calls", toolCalls);
        agentSpan.setAttribute("voltlock.rejected_count", rejectedCount);
        agentSpan.setAttribute("voltlock.input_tokens", inputTokens);
        agentSpan.setAttribute("voltlock.output_tokens", outputTokens);
        agentSpan.setAttribute("voltlock.latency_ms", Date.now() - startMs);
      }
    );
  });

  return {
    conversationId: opts.conversationId,
    traceId,
    finalReply,
    mode: opts.mode,
    llmCalls,
    toolCalls,
    rejectedCount,
    inputTokens,
    outputTokens,
    latencyMs: Date.now() - startMs,
  };
}
