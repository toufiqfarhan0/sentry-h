import "dotenv/config";
import { z } from "zod";

export const VOLTLOCK_MODES = ["baseline", "v1-serial-control", "v2-atomic-tx"] as const;
export type VoltLockMode = (typeof VOLTLOCK_MODES)[number];

const EnvSchema = z.object({
  SENTRY_DSN: z.string().optional().default(""),
  SENTRY_ENVIRONMENT: z.string().optional().default("baseline"),
  SENTRY_RELEASE: z.string().optional().default("voltlock@1.0.0"),
  GROQ_API_KEY: z.string().optional().default(""),
  GROQ_MODEL: z.string().optional().default("qwen/qwen3.8-27b"),
  DATABASE_URL: z.string().optional().default(""),
  PORT: z.coerce.number().int().min(1).max(65535).default(4040),
});

export function getConfig() {
  return EnvSchema.parse(process.env);
}

export const DEPOT_ID = 1;
export const DEPOT_CAP_KW = 150;
export const LOCK_TIMEOUT_MS = 2000;
export const STATEMENT_TIMEOUT_MS = 5000;

export function formatMinutes(totalMin: number): string {
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}
