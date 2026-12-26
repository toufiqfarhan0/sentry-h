import "dotenv/config";
import * as Sentry from "@sentry/node";

const dsn = process.env.SENTRY_DSN?.trim() || undefined;
const environment = process.env.SENTRY_ENVIRONMENT?.trim() || "baseline";
const release = process.env.SENTRY_RELEASE?.trim() || "voltlock@1.0.0";

if (dsn) {
  Sentry.init({
    dsn,
    environment,
    release,
    tracesSampleRate: 1.0,
    // @sentry/node v11 enables groqIntegration + pg/http tracing automatically
    // and records gen_ai inputs/outputs by default (synthetic fleet prompts only — no PII).
    dataCollection: {
      genAI: {
        inputs: true,
        outputs: true,
      },
    },
  });
}

export { Sentry };
