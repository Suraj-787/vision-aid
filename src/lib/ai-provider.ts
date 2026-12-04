/**
 * Which AI service answers questions, and how the interface names it.
 *
 * One variable, AI_PROVIDER, decides both: the server reads it on every request
 * (src/lib/server/ask/config.ts), and next.config.ts copies the same value into the
 * browser bundle as NEXT_PUBLIC_AI_PROVIDER at build time, so the privacy wording
 * always names the service that actually receives the photo and question. Only
 * "groq" selects Groq; anything else (including unset) keeps Google Gemini.
 * The provider name is not a secret; API keys never pass through here.
 */
export type AiProvider = "gemini" | "groq";

export function parseAiProvider(value: unknown): AiProvider {
  return typeof value === "string" && value.trim().toLowerCase() === "groq" ? "groq" : "gemini";
}

export interface AiServiceNames {
  /** In a sentence: "sends your photo and question to {service}". */
  service: string;
  /** Short form: "sends your photo and question to {short} straight away". */
  short: string;
  /** The sending heading. */
  asking: string;
}

export const AI_SERVICE_NAMES: Record<AiProvider, AiServiceNames> = {
  gemini: { service: "Google's Gemini service", short: "Google Gemini", asking: "Asking Gemini…" },
  groq: { service: "Groq's AI service", short: "Groq", asking: "Asking the AI…" },
};

/** The provider this build of the interface was made for (set from AI_PROVIDER by next.config.ts). */
export const CLIENT_AI_PROVIDER: AiProvider = parseAiProvider(process.env.NEXT_PUBLIC_AI_PROVIDER);

/** How the interface names the AI service in this build. */
export const aiService: AiServiceNames = AI_SERVICE_NAMES[CLIENT_AI_PROVIDER];
