import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AI_SERVICE_NAMES, aiService, CLIENT_AI_PROVIDER, parseAiProvider } from "./ai-provider.ts";
import { readAskConfig } from "./server/ask/config.ts";

describe("AI provider selection", () => {
  it("only the word groq selects Groq; anything else keeps Gemini", () => {
    for (const v of ["groq", "GROQ", " groq ", "Groq\n"]) assert.equal(parseAiProvider(v), "groq", JSON.stringify(v));
    for (const v of [undefined, null, "", "gemini", "openai", "groqq", "g roq", 1, {}]) assert.equal(parseAiProvider(v), "gemini", JSON.stringify(v));
  });

  it("the interface names the service that receives the photo", () => {
    assert.equal(AI_SERVICE_NAMES.gemini.service, "Google's Gemini service");
    assert.equal(AI_SERVICE_NAMES.groq.service, "Groq's AI service");
    assert.equal(AI_SERVICE_NAMES.groq.short, "Groq");
    assert.doesNotMatch(JSON.stringify(AI_SERVICE_NAMES.groq), /Gemini|Google/);
  });

  it("without NEXT_PUBLIC_AI_PROVIDER (tests, old builds) the wording stays Gemini", () => {
    assert.equal(CLIENT_AI_PROVIDER, "gemini");
    assert.equal(aiService.short, "Google Gemini");
  });
});

describe("readAskConfig with AI_PROVIDER", () => {
  const GROQ_KEY = "gsk_test0123456789abcdefghijklmnop";
  const GEMINI_KEY = "test-key-0123456789-abcdefghij";

  it("groq uses GROQ_API_KEY and GROQ_MODEL, and accepts an organisation/model ID", () => {
    const r = readAskConfig({ AI_PROVIDER: "groq", GROQ_API_KEY: ` ${GROQ_KEY}\n`, GROQ_MODEL: " qwen/qwen3.8-27b " });
    assert.ok(r.ok);
    assert.equal(r.provider, "groq");
    assert.equal(r.apiKey, GROQ_KEY);
    assert.equal(r.model, "qwen/qwen3.8-27b");
  });

  it("groq never falls back to the Gemini key or model", () => {
    const r = readAskConfig({ AI_PROVIDER: "groq", GEMINI_API_KEY: GEMINI_KEY, GEMINI_MODEL: "gemini-3.5-flash-lite" });
    assert.ok(!r.ok && r.code === "API_KEY_NOT_CONFIGURED" && r.problem === "GROQ_API_KEY is not set.");
    const m = readAskConfig({ AI_PROVIDER: "groq", GROQ_API_KEY: GROQ_KEY, GEMINI_MODEL: "gemini-3.5-flash-lite" });
    assert.ok(!m.ok && m.code === "MODEL_NOT_CONFIGURED" && m.problem === "GROQ_MODEL is not set.");
  });

  it("rejects malformed Groq model IDs and keys, naming variables but never values", () => {
    for (const model of ["a/b/c", "/x", "x/", "has space/m", "x;rm"]) {
      const r = readAskConfig({ AI_PROVIDER: "groq", GROQ_API_KEY: GROQ_KEY, GROQ_MODEL: model });
      assert.ok(!r.ok && r.code === "SERVER_NOT_CONFIGURED", model);
    }
    const k = readAskConfig({ AI_PROVIDER: "groq", GROQ_API_KEY: `"${GROQ_KEY}"`, GROQ_MODEL: "m" });
    assert.ok(!k.ok && !k.problem.includes(GROQ_KEY) && k.problem.startsWith("GROQ_API_KEY"));
  });

  it("without AI_PROVIDER the Gemini configuration works exactly as before", () => {
    const r = readAskConfig({ GEMINI_API_KEY: GEMINI_KEY, GEMINI_MODEL: "gemini-3.5-flash-lite", GROQ_API_KEY: GROQ_KEY });
    assert.ok(r.ok);
    assert.equal(r.provider, "gemini");
    assert.equal(r.apiKey, GEMINI_KEY);
    // the Gemini model pattern still refuses a slash
    assert.equal(readAskConfig({ GEMINI_API_KEY: GEMINI_KEY, GEMINI_MODEL: "models/x" }).ok, false);
  });
});
