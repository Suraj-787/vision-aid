import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import { SlidingWindowLimiter } from "@/lib/server/rate-limit";
import { readAskConfig } from "./config.ts";
import { classifyUpstreamError, describeUpstreamError } from "./errors.ts";
import type { GeminiClient } from "./gemini.ts";
import { buildGroqRequest, cleanGroqText, createGroqClient, GroqApiError, GROQ_JSON_SHAPE } from "./groq.ts";
import { handleAsk, type AskDeps } from "./handler.ts";
import { askRequest, makeJpeg, toBase64, VALID_ANSWER, VALID_MODEL_OUTPUT } from "./test-utils.ts";

/**
 * The Groq client against a local fake Groq server: the exact HTTP request is checked without
 * network access, a real key or quota.
 */
const API_KEY = "gsk_FAKEKEY0123456789abcdefghijklmnopqrstuv";
const MODEL = "qwen/qwen3.8-27b";
const IMAGE = toBase64(makeJpeg());
const QUESTION = "What does the label say?";

interface Recorded { method: string; url: string; headers: IncomingMessage["headers"]; body: string }
let server: ReturnType<typeof createServer>;
let baseUrl = "";
let requests: Recorded[] = [];
let respond: (req: IncomingMessage, res: ServerResponse) => void = () => {};

const completion = (content: string, finish = "stop") =>
  JSON.stringify({ choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: finish }] });

function json(res: ServerResponse, status: number, body: string, headers: Record<string, string> = {}) {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(body);
}

before(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      requests.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body: Buffer.concat(chunks).toString("utf8") });
      respond(req, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/openai/v1`;
});

after(async () => {
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  requests = [];
  respond = (_req, res) => json(res, 200, completion(JSON.stringify(VALID_MODEL_OUTPUT)));
});

const input = { apiKey: API_KEY, model: MODEL, imageBase64: IMAGE, question: QUESTION };

describe("the request sent to Groq", () => {
  it("is one POST to chat/completions with the key only in the Authorization header", async () => {
    const out = await createGroqClient({ baseUrl }).generate(input);
    assert.equal(requests.length, 1);
    const [req] = requests;
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/openai/v1/chat/completions");
    assert.equal(req.headers.authorization, `Bearer ${API_KEY}`);
    assert.ok(!req.url.includes(API_KEY) && !req.body.includes(API_KEY), "key is not in the URL or body");
    assert.deepEqual(JSON.parse(out.text ?? ""), VALID_MODEL_OUTPUT);
    assert.equal(out.finishReason, "STOP");
  });

  it("sends the configured model, the JPEG as a data URL, and the question as delimited data", async () => {
    await createGroqClient({ baseUrl }).generate(input);
    const body = JSON.parse(requests[0].body);
    assert.equal(body.model, MODEL);
    assert.equal(body.messages.length, 2);
    const [system, user] = body.messages;
    assert.equal(system.role, "system");
    assert.match(system.content, /NOT a navigation or obstacle-avoidance system/);
    assert.match(system.content, /NEVER recommend, calculate or adjust a dose/);
    assert.ok(system.content.endsWith(GROQ_JSON_SHAPE), "the exact JSON shape is part of the instruction");
    assert.equal(user.role, "user");
    assert.deepEqual(user.content[0], { type: "image_url", image_url: { url: `data:image/jpeg;base64,${IMAGE}` } });
    assert.equal(user.content[1].type, "text");
    assert.match(user.content[1].text, /<question>\nWhat does the label say\?\n<\/question>/);
  });

  it("asks for JSON, hides reasoning (required with JSON mode), and does not stream", async () => {
    await createGroqClient({ baseUrl }).generate(input);
    const body = JSON.parse(requests[0].body);
    assert.deepEqual(body.response_format, { type: "json_object" });
    assert.equal(body.reasoning_format, "hidden");
    assert.equal(body.reasoning_effort, "none");
    assert.equal(body.stream, false);
    assert.ok(body.max_completion_tokens > 500 && body.max_completion_tokens <= 2000);
    assert.equal(body.tools, undefined);
  });

  it("carries the answer-language directive in the same single request", async () => {
    await createGroqClient({ baseUrl }).generate({ ...input, responseLanguage: "hi-IN" });
    assert.equal(requests.length, 1);
    assert.match(JSON.parse(requests[0].body).messages[0].content, /ANSWER LANGUAGE[\s\S]*Hindi in Devanagari script/);
  });

  it("the JSON shape names every field the server validates", () => {
    for (const key of Object.keys(VALID_MODEL_OUTPUT)) assert.ok(GROQ_JSON_SHAPE.includes(`"${key}"`), key);
    for (const key of ["denomination", "evidence", "expiry_date", "expiry_kind", "manufacturing_date", "date_text"]) {
      assert.ok(GROQ_JSON_SHAPE.includes(`"${key}"`), key);
    }
  });

  it("buildGroqRequest never includes the API key", () => {
    assert.ok(!JSON.stringify(buildGroqRequest(input)).includes(API_KEY));
  });
});

describe("reading Groq's reply", () => {
  it("strips leftover reasoning and a Markdown code fence", () => {
    assert.equal(cleanGroqText('<think>hmm</think>\n{"a":1}'), '{"a":1}');
    assert.equal(cleanGroqText('```json\n{"a":1}\n```'), '{"a":1}');
    assert.equal(cleanGroqText('  {"a":1}  '), '{"a":1}');
  });

  it("maps finish reasons; a missing or non-text message gives no text", async () => {
    respond = (_req, res) => json(res, 200, completion("{}", "length"));
    assert.equal((await createGroqClient({ baseUrl }).generate(input)).finishReason, "MAX_TOKENS");
    respond = (_req, res) => json(res, 200, JSON.stringify({ choices: [] }));
    assert.equal((await createGroqClient({ baseUrl }).generate(input)).text, undefined);
    respond = (_req, res) => json(res, 200, "not json at all");
    assert.equal((await createGroqClient({ baseUrl }).generate(input)).text, undefined);
  });
});

describe("Groq failures: one attempt, safe codes, nothing of Groq's message kept", () => {
  const SECRET_MESSAGE = "SECRET-GROQ-DETAIL about the account";
  const cases: Array<[number, string, string]> = [
    [401, "invalid_request_error", "UPSTREAM_AUTH"],
    [403, "permission_error", "UPSTREAM_AUTH"],
    [429, "rate_limit_exceeded", "UPSTREAM_QUOTA"],
    [413, "invalid_request_error", "UPSTREAM_ERROR"],
    [498, "capacity_exceeded", "UPSTREAM_UNAVAILABLE"],
    [500, "internal_server_error", "UPSTREAM_UNAVAILABLE"],
    [503, "service_unavailable", "UPSTREAM_UNAVAILABLE"],
    [400, "invalid_request_error", "UPSTREAM_ERROR"],
  ];
  for (const [status, type, code] of cases) {
    it(`${status} -> ${code}, after exactly one request`, async () => {
      respond = (_req, res) => json(res, status, JSON.stringify({ error: { message: SECRET_MESSAGE, type } }), status === 429 ? { "retry-after": "7" } : {});
      const err = await createGroqClient({ baseUrl }).generate(input).then(() => null, (e) => e);
      assert.ok(err instanceof GroqApiError);
      assert.equal(err.status, status);
      assert.equal(classifyUpstreamError(err), code);
      assert.equal(requests.length, 1, "never retried");
      assert.ok(!String(err.message).includes("SECRET"), "Groq's message text is not kept");
      const logged = describeUpstreamError(err);
      assert.ok(!logged.includes("SECRET"));
      assert.match(logged, new RegExp(`status=${status}`));
    });
  }

  it("times out after the configured time and is classified as a timeout", async () => {
    respond = () => {}; // never answers
    const err = await createGroqClient({ baseUrl, timeoutMs: 200 }).generate(input).then(() => null, (e) => e);
    assert.equal(classifyUpstreamError(err), "UPSTREAM_TIMEOUT");
    assert.equal(requests.length, 1);
  });

  it("is abandoned at once when the browser disconnects", async () => {
    respond = () => {};
    const controller = new AbortController();
    const pending = createGroqClient({ baseUrl, timeoutMs: 20_000 }).generate({ ...input, signal: controller.signal });
    setTimeout(() => controller.abort(), 100);
    const outcome = await Promise.race([pending.then(() => "resolved", (e: Error) => e.name), new Promise((r) => setTimeout(() => r("still waiting"), 3000))]);
    assert.equal(outcome, "AbortError");
  });

  it("a network failure is reported as the service being unavailable", async () => {
    const err = await createGroqClient({ baseUrl: "http://127.0.0.1:9/openai/v1", timeoutMs: 2000 }).generate(input).then(() => null, (e) => e);
    assert.equal(classifyUpstreamError(err), "UPSTREAM_UNAVAILABLE");
  });
});

describe("handleAsk with AI_PROVIDER=groq against the fake Groq server", () => {
  function deps(env: Record<string, string>): AskDeps & { logs: string[]; geminiCalls: number } {
    const logs: string[] = [];
    const tracker = { geminiCalls: 0 };
    const gemini: GeminiClient = { generate: async () => { tracker.geminiCalls++; throw new Error("gemini must not be called"); } };
    return Object.assign(tracker, {
      readConfig: () => readAskConfig(env),
      gemini,
      groq: createGroqClient({ baseUrl, timeoutMs: 400 }),
      perClient: new SlidingWindowLimiter(20, 600_000),
      overall: new SlidingWindowLimiter(120, 3_600_000),
      inFlight: new Set<string>(),
      now: () => Date.now(),
      log: (l: string) => logs.push(l),
      logs,
    });
  }
  const GROQ_ENV = { AI_PROVIDER: "groq", GROQ_API_KEY: API_KEY, GROQ_MODEL: MODEL };

  it("answers through Groq only, with the same validated result as Gemini", async () => {
    const d = deps(GROQ_ENV);
    const res = await handleAsk(askRequest({ image: IMAGE, question: QUESTION }), d);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), VALID_ANSWER);
    assert.equal(requests.length, 1);
    assert.equal(d.geminiCalls, 0);
    assert.ok(!d.logs.join("\n").includes(API_KEY));
  });

  it("a reply that does not match the schema becomes a controlled error, never raw text", async () => {
    respond = (_req, res) => json(res, 200, completion(JSON.stringify({ answer: "only an answer" })));
    const res = await handleAsk(askRequest({ image: IMAGE, question: QUESTION }), deps(GROQ_ENV));
    assert.equal(res.status, 502);
    assert.equal((await res.json()).error.code, "INVALID_MODEL_RESPONSE");
  });

  it("Groq's rate limit is reported as the usage limit with Retry-After, and not retried", async () => {
    respond = (_req, res) => json(res, 429, JSON.stringify({ error: { message: "x", type: "rate_limit_exceeded" } }), { "retry-after": "7" });
    const res = await handleAsk(askRequest({ image: IMAGE, question: QUESTION }), deps(GROQ_ENV));
    assert.equal(res.status, 429);
    assert.equal((await res.json()).error.code, "UPSTREAM_QUOTA");
    assert.ok(res.headers.get("retry-after"));
    assert.equal(requests.length, 1);
  });

  it("without GROQ_API_KEY no request is made and the configuration error is reported", async () => {
    const d = deps({ AI_PROVIDER: "groq", GROQ_MODEL: MODEL, GEMINI_API_KEY: "a-gemini-key-0123456789abcdef" });
    const res = await handleAsk(askRequest({ image: IMAGE, question: QUESTION }), d);
    assert.equal((await res.json()).error.code, "API_KEY_NOT_CONFIGURED");
    assert.equal(requests.length, 0);
    assert.match(d.logs.join("\n"), /GROQ_API_KEY is not set/);
  });

  it("an unexpected missing Groq client gives a controlled internal error", async () => {
    const d = deps(GROQ_ENV);
    delete d.groq;
    const res = await handleAsk(askRequest({ image: IMAGE, question: QUESTION }), d);
    assert.equal((await res.json()).error.code, "INTERNAL_ERROR");
  });
});
