# Model and quota notes

Free-tier availability, pricing and quotas change. Everything here was checked
on **2026-11-02** and must be re-verified before Milestone 5 and before any demo.

## Tap-to-Ask model (primary)

Configured server-side with `GEMINI_MODEL`, read by `POST /api/ask` (no default
model: if it is unset the endpoint reports a configuration error and calls nothing). Must be a Flash-family model with image input and structured
outputs.

**Do not assume a model is free or has quota.** Free-tier availability, limits
and pricing change, and they are applied per project. Before Milestone 5 and
before any demo, confirm in Google AI Studio (https://aistudio.google.com/rate-limit
and the Projects page) that:
1. the exact model ID you set in `GEMINI_MODEL` is available to your project;
2. which tier your project is on and whether that model has Free-tier quota;
3. your project's RPM, TPM and RPD for that model.

Record what you saw (date, model, tier, limits) here. The table below is what the
public docs showed on 2026-11-02 — observations to start from, not guarantees.

| | `gemini-3.8-flash` (candidate) | `gemini-3.5-flash-lite` (candidate) |
|---|---|---|
| Status | Stable | Stable |
| Inputs / output | Text, image, video, audio, PDF → text | Text, image, video, audio, PDF → text |
| Structured outputs | Supported | Supported |
| Thinking | Supported: low / medium / high ("minimal" returns an error) | Supported |
| Free tier (Standard), public pricing page | Listed as free of charge | Listed as free of charge |
| Paid input / output per 1M tokens | $0.75 / $3.75 until 2026-12-31; $1.50 / $7.50 from 2027-01-01 | $0.30 / $2.50 |
| Used to improve Google's products | Free tier: **Yes** · Paid: No | Free tier: **Yes** · Paid: No |

Suggested evaluation order, once AI Studio confirms availability for your
project: `gemini-3.8-flash` first for reading accuracy (labels, dates, small
print), then `gemini-3.5-flash-lite` if quality is sufficient and quota/cost
matters more; compare in Milestone 8. Your earlier AI Studio dashboard snapshot
(below) showed only Live/audio models, so Flash limits for your project are
still unknown.

### Image input facts
- Supported MIME types include `image/jpeg` (also PNG, WEBP, HEIC, HEIF). VisionAid sends JPEG.
- Tokens: 258 if both sides ≤ 384 px; larger images are tiled into 768 × 768
  tiles at 258 tokens each (roughly: crop unit = floor(min(w, h) / 1.5)).
- `media_resolution` (Gemini 3+) sets the maximum tokens per image; higher
  helps fine text but costs tokens and latency. It is not set by VisionAid.
- Milestone 8 sends photos up to 1280 px on the longest side (about four tiles,
  roughly 1000 input tokens, by the tiling rule above) instead of 768 px (one
  tile). This is reasoned from the documentation, not measured: check latency,
  token use and cost for your project, and OCR accuracy on real labels.
- Inline data limit: 100 MB per request (50 MB for PDFs). Our images are far smaller.

### Observed availability (2026-11-05, point in time only)
With a real key, the exact `/api/ask` request (image, system instruction, JSON
schema) returned a correct structured answer from `gemini-3.5-flash-lite`, so the
request shape is accepted by the real API. Several requests to both
`gemini-3.8-flash` and `gemini-3.5-flash-lite` intermittently failed with 503
`UNAVAILABLE` ("high demand") or 504 `DEADLINE_EXCEEDED`, including plain
text-only requests, so these are Google capacity conditions. Availability changes
from minute to minute and per model; re-check in AI Studio and use Try again.

### Milestone 6 schema verification (2026-11-06, real API)
The Milestone 6 response schema (nested `currency` and `expiry` objects with
nullable fields, string enums for `intent` and `confidence`, all fields required,
`additionalProperties: false`) was accepted by the real API on the first attempt
with `GEMINI_MODEL=gemini-3.5-flash-lite`. Five synthetic label images (a label with
MFG and EXP, a past best-before, a manufacturing-date-only label, a medicine
label asked a dosing question, and a drawn banknote mock-up) were sent in six
calls: five returned valid structured replies and one hit an intermittent 503
(Google overload) and succeeded on retry. Every reply was consistent with the
printed text. These are
a handful of staged examples, **not** an accuracy measurement. Larger or more
complex schemas can be rejected by constrained decoding (HTTP 400); this one was
not.

### Structured output facts (docs checked 2026-11-04)
- JSON Schema subset: nullable fields use `{"type": ["string", "null"]}`; `required`
  and `additionalProperties` are supported. `minLength`/`maxLength` are **not**
  enforced by the API (they are stripped), so VisionAid enforces its own length
  limits in `src/lib/ask/ask-result.ts`.
- The docs say the output is syntactically valid JSON but values must still be
  validated by the application, which `/api/ask` does for every field.

### API surface
**Used by `/api/ask` (Milestone 5): `ai.models.generateContent`** — one stateless
request per question carrying the image part, the question, a system
instruction, `responseMimeType: "application/json"` and `responseJsonSchema`.
No thinking, media-resolution or output-token settings are sent: they are model
specific (for example some models reject certain thinking levels) and the model is
your choice. These fields exist in the installed `@google/genai` 2.32.0. The SDK also has a newer `ai.interactions`
client, which the current docs lead with; it is not used. Field names were
re-verified for Milestone 5 on 2026-11-04 (`responseMimeType`, `responseJsonSchema`,
`systemInstruction`, `httpOptions.timeout`, `httpOptions.retryOptions`).

## Quotas

- Limits are per Google Cloud **project**, not per API key, across RPM, TPM and
  RPD; RPD resets at midnight Pacific. Limits are not guaranteed and vary by
  tier and model (https://ai.google.dev/gemini-api/docs/rate-limits).
- Exceeding a limit returns HTTP 429 / `RESOURCE_EXHAUSTED`. VisionAid shows a
  clear message, honours `Retry-After` and never retries indefinitely.
- One request per question, small images and short answers keep usage low.
  App-side rate limits on `/api/ask` protect the shared quota.

## Free-tier privacy caution

Google's pricing page marks Free-tier content as **used to improve Google's
products** (paid tier: not used). For free-tier testing:
- use staged scenes, your own products/notes, and consenting participants;
- avoid faces and bystanders, prescriptions with personal details, addresses,
  ID cards, bank cards, screens and private documents;
- review https://ai.google.dev/gemini-api/terms before testing with real users,
  and consider a paid tier for any real-user study.

Browser speech recognition may process audio through an external service run
by the browser or its provider (server-based by default per MDN; on-device
recognition is not available on mobile browsers). The optional Sarvam fallback
(Milestone 7, not integrated) would send audio to Sarvam. These are separate
processors with their own terms. Typed input is always available instead.

## Live Mode model (optional, not the default)

The Milestone 3 token endpoint is locked to `gemini-3.8-live` (verified
2026-11-01, https://ai.google.dev/gemini-api/docs/models), configured with
`GEMINI_LIVE_MODEL` and an allowlist in `src/lib/server/env.ts`. It is disabled
unless `ENABLE_LIVE_MODE=true` and only relevant if the optional Live Mode is
revived (`docs/live-token.md`).

### Dashboard snapshot (historical, Live/audio models only)

Your AI Studio dashboard for project **AutoToon**, Free Tier, 28-day view:

| Dashboard model label | RPM | TPM | RPD |
|---|---:|---:|---:|
| Gemini 2.5 Flash Native Audio Dialog | Unlimited | 1M | Unlimited |
| Gemini 3 Flash Live | Unlimited | 65K | Unlimited |
| Gemini 3.5 Live Translate | Unlimited | 20K | Unlimited |
| Gemini 3.5 Transcribe Live | Unlimited | 20K | Unlimited |
| Gemini 3.8 Live | Unlimited | 65K | Unlimited |
| Gemini 3.8 Live Extended Thinking | Unlimited | 65K | Unlimited |

These were observations at the time, not guarantees; "Unlimited" RPM/RPD does
not mean unlimited usage.

## Sarvam (optional STT fallback; evaluated in Milestone 7 — not integrated)

**Decision (2026-11-06):** browser-native recognition and `speechSynthesis` are
used; Sarvam is *not* integrated and no `SARVAM_API_KEY` is read anywhere. It is
proposed only as a future option if physical-device tests show browser
recognition is unusable for Hindi or Kannada on the target phones, and only with
explicit approval (it would send the user's voice to an additional third-party
processor). The details below are unverified notes from earlier planning.

Sarvam documents a REST speech-to-text API (Saaras v3/v4 models) supporting
`en-IN`, `hi-IN` and `kn-IN` among 22+ Indian languages
(https://docs.sarvam.ai/api-reference/speech-to-text/transcribe). Before any
integration, verify: request format and accepted audio types, clip length
limits, pricing/free credits, data retention, and authentication
(server-side `SARVAM_API_KEY` only).

## Groq alternative provider (`AI_PROVIDER=groq`, added 2026-12-04)

Why: on 2026-12-04 the project's Gemini key was refused for every listed model with
403 PERMISSION_DENIED ("The Gemini API free tier is not available for this project"),
a project-level block that only billing removes.

Facts checked in Groq's documentation on 2026-12-04 (console.groq.com/docs: vision,
structured outputs, reasoning, rate limits, errors):
- Vision models accept `image_url` parts, including base64 `data:` URLs; up to 20 MB
  per request and 3 images per request. Example vision model: `qwen/qwen3.8-27b`.
- JSON mode (`response_format: {"type":"json_object"}`) works with images; strict
  schema mode is not relied on, so the server validates as for Gemini.
- Reasoning models in JSON mode need `reasoning_format` `parsed` or `hidden`
  (`raw` returns 400); qwen accepts `reasoning_effort` none/default/low/medium/high.
- 429 carries `retry-after`; 498 means flex-tier capacity exceeded.
- The rate-limit table lists, for the qwen vision model on the Developer plan, 30 RPM,
  1K RPD, 8K TPM and 200K TPD. Free-tier figures are shown per account in the console
  (https://console.groq.com/settings/limits); **do not assume them**. With a
  several-thousand-token photo request, plan on about one question per minute.

Not yet verified: a real Groq answer with this project's key (no key was set when
this was written).

## Official documentation starting points

- Models: https://ai.google.dev/gemini-api/docs/models
- Pricing: https://ai.google.dev/gemini-api/docs/pricing
- Rate limits: https://ai.google.dev/gemini-api/docs/rate-limits
- Image understanding: https://ai.google.dev/gemini-api/docs/image-understanding
- Structured outputs: https://ai.google.dev/gemini-api/docs/structured-output
- File input methods: https://ai.google.dev/gemini-api/docs/file-input-methods
- Web Speech API: https://developer.mozilla.org/en-US/docs/Web/API/Web_Speech_API
- Live API (optional mode): https://ai.google.dev/gemini-api/docs/live-api
