import "server-only";
import { looksLikeApiKey } from "@/lib/server/env";
import type { AskServerErrorCode } from "@/lib/ask/ask-api";
import { parseAiProvider, type AiProvider } from "@/lib/ai-provider";

export type AskConfig =
  | { ok: true; provider: AiProvider; apiKey: string; model: string; allowedOrigins: string[] }
  | { ok: false; code: AskServerErrorCode; problem: string; allowedOrigins: string[] };

// A bare model ID as shown in AI Studio, e.g. "gemini-x-flash". No slashes or spaces.
const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
// Groq model IDs may have one organisation prefix, e.g. "qwen/qwen3.8-27b".
const GROQ_MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}(\/[A-Za-z0-9][A-Za-z0-9._-]{0,99})?$/;

const PROVIDER_VARS: Record<AiProvider, { key: string; model: string; modelPattern: RegExp; modelHint: string }> = {
  gemini: { key: "GEMINI_API_KEY", model: "GEMINI_MODEL", modelPattern: MODEL_ID_PATTERN, modelHint: "use the bare ID from AI Studio" },
  groq: { key: "GROQ_API_KEY", model: "GROQ_MODEL", modelPattern: GROQ_MODEL_ID_PATTERN, modelHint: "use the model ID from the Groq console" },
};

/**
 * Reads the server-only configuration for /api/ask. AI_PROVIDER chooses the answer service:
 * "groq" uses GROQ_API_KEY and GROQ_MODEL; anything else (or unset) uses GEMINI_API_KEY and
 * GEMINI_MODEL, as before. Deliberately has NO default model: if the model is unset the endpoint
 * reports a configuration error instead of silently choosing one (availability and quota differ
 * per account). `problem` names variables, never values, and is for the server log only.
 * GEMINI_LIVE_MODEL and ENABLE_LIVE_MODE belong to Live Mode and are not read here.
 */
export function readAskConfig(
  env: Record<string, string | undefined> = process.env,
): AskConfig {
  const allowedOrigins = (env.ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((o) => o.trim().toLowerCase())
    .filter(Boolean);

  const provider = parseAiProvider(env.AI_PROVIDER);
  const vars = PROVIDER_VARS[provider];

  const apiKey = env[vars.key]?.trim();
  if (!apiKey) {
    return { ok: false, code: "API_KEY_NOT_CONFIGURED", problem: `${vars.key} is not set.`, allowedOrigins };
  }
  if (!looksLikeApiKey(apiKey)) {
    return {
      ok: false,
      code: "SERVER_NOT_CONFIGURED",
      problem: `${vars.key} is set but does not look like an API key (quotes, spaces or a pasted 'KEY=').`,
      allowedOrigins,
    };
  }

  const model = env[vars.model]?.trim();
  if (!model) {
    return { ok: false, code: "MODEL_NOT_CONFIGURED", problem: `${vars.model} is not set.`, allowedOrigins };
  }
  if (!vars.modelPattern.test(model)) {
    return {
      ok: false,
      code: "SERVER_NOT_CONFIGURED",
      problem: `${vars.model} is not a valid model ID (${vars.modelHint}).`,
      allowedOrigins,
    };
  }

  return { ok: true, provider, apiKey, model, allowedOrigins };
}
