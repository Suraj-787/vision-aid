import "server-only";
import type { GeminiClient, GeminiInput, GeminiOutput } from "@/lib/server/ask/gemini";
import { buildSystemInstruction, buildUserText } from "@/lib/server/ask/prompt";

/**
 * Groq as an alternative answer provider (selected with AI_PROVIDER=groq).
 *
 * Groq exposes an OpenAI-compatible chat-completions API, called here with plain
 * fetch, so no SDK dependency is added. Same contract as the Gemini client:
 * exactly ONE request per question, no retries of any kind, a 30 s timeout, and
 * the request is abandoned when the browser disconnects. Verified against Groq's
 * documentation on 2026-12-04:
 *  - endpoint https://api.groq.com/openai/v1/chat/completions, "Authorization: Bearer <key>";
 *  - images as {"type":"image_url","image_url":{"url":"data:image/jpeg;base64,..."}} (vision models,
 *    for example qwen/qwen3.8-27b; requests up to 20 MB, VisionAid sends at most about 2.7 MB);
 *  - JSON mode with an image: response_format {"type":"json_object"};
 *  - qwen3.8 is a reasoning model: with JSON mode, reasoning_format must be "parsed" or "hidden"
 *    (the default, "raw", returns a 400), and reasoning_effort "none" turns reasoning off.
 * JSON mode does not enforce the schema, so the instruction includes the exact shape and the server
 * validates every reply against the schema anyway (model-output.ts), as for Gemini.
 *
 * Errors are thrown as GroqApiError with the HTTP status and Groq's error *type* only; Groq's error
 * message text is never kept, logged or returned (classifyUpstreamError maps the status).
 */

export const GROQ_BASE_URL = "https://api.groq.com/openai/v1";
export const DEFAULT_GROQ_TIMEOUT_MS = 30_000;
/** Enough for a full answer with printed text; keeps the request small against per-minute token limits. */
export const GROQ_MAX_COMPLETION_TOKENS = 1500;

/** The exact JSON shape, appended to the instruction because JSON mode does not enforce a schema. */
export const GROQ_JSON_SHAPE =
  'Reply with ONE JSON object and nothing else, exactly in this shape (use null where a field does not apply): ' +
  '{"intent":"scene_description|text_reading|medicine_label|currency_identification|expiry_date|general_question|unknown",' +
  '"answer":"...","details":null,"uncertainty":null,"confidence":"low|medium|high","printed_text":null,"printed_instructions":null,' +
  '"currency":{"denomination":null,"currency":null,"evidence":null},' +
  '"expiry":{"expiry_date":null,"expiry_kind":null,"manufacturing_date":null,"date_text":null}}';

export class GroqApiError extends Error {
  readonly status: number;
  constructor(status: number, type: string | null) {
    // Only an upper-case error *type* (never Groq's free-text message) goes into the message, in the
    // {"error":{"status":...}} form that describeUpstreamError already knows how to read safely.
    const safeType = type && /^[a-z_]{2,40}$/i.test(type) ? type.toUpperCase() : null;
    super(JSON.stringify({ error: { status: safeType } }));
    this.name = "GroqApiError";
    this.status = status;
  }
}

interface GroqClientOptions {
  timeoutMs?: number;
  /** Tests only: point at a local fake server. Never set in production. */
  baseUrl?: string;
  /** Tests only. */
  fetchImpl?: typeof fetch;
}

function finishReason(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  if (raw === "stop") return "STOP";
  if (raw === "length") return "MAX_TOKENS";
  return raw.toUpperCase();
}

/** Removes reasoning a model may still put in the text, and a Markdown code fence around the JSON. */
export function cleanGroqText(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .trim()
    .replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1")
    .trim();
}

export function buildGroqRequest(input: GeminiInput) {
  return {
    model: input.model,
    messages: [
      { role: "system", content: `${buildSystemInstruction(input.responseLanguage ?? null)}\n\n${GROQ_JSON_SHAPE}` },
      {
        role: "user",
        content: [
          { type: "image_url", image_url: { url: `data:image/jpeg;base64,${input.imageBase64}` } },
          { type: "text", text: buildUserText(input.question) },
        ],
      },
    ],
    response_format: { type: "json_object" },
    reasoning_format: "hidden",
    reasoning_effort: "none",
    temperature: 0.2,
    max_completion_tokens: GROQ_MAX_COMPLETION_TOKENS,
    stream: false,
  };
}

export function createGroqClient(options: GroqClientOptions = {}): GeminiClient {
  const timeoutMs = options.timeoutMs ?? DEFAULT_GROQ_TIMEOUT_MS;
  const baseUrl = (options.baseUrl ?? GROQ_BASE_URL).replace(/\/$/, "");

  return {
    async generate(input: GeminiInput): Promise<GeminiOutput> {
      const fetchImpl = options.fetchImpl ?? fetch;
      const signal = input.signal
        ? AbortSignal.any([AbortSignal.timeout(timeoutMs), input.signal])
        : AbortSignal.timeout(timeoutMs);

      const response = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${input.apiKey}` },
        body: JSON.stringify(buildGroqRequest(input)),
        signal,
      });
      const raw = await response.text();
      let body: unknown = null;
      try {
        body = JSON.parse(raw);
      } catch {
        body = null;
      }

      if (!response.ok) {
        const type = (body as { error?: { type?: unknown } } | null)?.error?.type;
        throw new GroqApiError(response.status, typeof type === "string" ? type : null);
      }

      const choice = (body as { choices?: Array<{ message?: { content?: unknown }; finish_reason?: unknown }> } | null)?.choices?.[0];
      const content = choice?.message?.content;
      return {
        text: typeof content === "string" ? cleanGroqText(content) : undefined,
        finishReason: finishReason(choice?.finish_reason),
      };
    },
  };
}
