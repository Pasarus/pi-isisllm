# Changelog

All notable changes to `pi-isisllm` are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## 0.4.0

### Added

- **System One decision models are registered as pi classifier models.** A new `decisions` section
  in `presets.json` curates the gateway's decision-model ids (first entry:
  `nemotron-3.5-decision-8b`, the platform's Nemotron 3.5 Decision 8B deployment). Each id is
  excluded from the discovered chat catalog unconditionally — they generate no text, so chatting
  with one would fail — and registered on the `isisllm` provider as a `type: "classifier"`,
  `api: "typesafe-system-one"` model, with the provider's existing credentials. Anything that
  resolves classifier models through pi's registry can then use them — for example an extension
  that gates, triages or routes work by judgement, calling
  `findOfType("classifier", "isisllm", <id>)` and `classify()`. The classifier models ride along
  on every discovery refresh, so they survive the live-only catalog replacing its chat models.
  The wire protocol is implemented in-repo (`systemone.ts`): pi's virtual-module surface does not
  expose its canonical classifier implementation to extensions, but provider composition uses
  whatever `classifiers` map an extension supplies, verbatim.

## 0.3.0

### Added

- **`qwen4-35b-a3b` is curated.** The gateway's Qwen 4 deployment (visible once the virtual key's
  model access was widened) registers with its own 1 048 576 token window and the whole of it as the
  output budget, plus `reasoning: true` and `input: ["text", "image"]`. Both
  capabilities were measured on 2026-12-10 rather than guessed: the deployment accepts a 1×1 PNG,
  emits `reasoning_content` by default, and stops doing so when
  `chat_template_kwargs {enable_thinking: false}` is sent, which is exactly pi's
  `qwen-chat-template` dialect. The token limits still come from `/v1/models`, so a re-tuned
  deployment needs no edit here.
- A `qwen4` reasoning pattern, so Qwen 4 ids the gateway starts serving tomorrow are registered as
  reasoning-capable with the Qwen thinking format instead of the conservative `(unverified)`
  defaults. It is bounded, so an unrelated `qwen40-mini` stays unguessed.

### Changed

- **`maxTokens` is the completion budget LiteLLM offers.** `clampMaxTokens` uses the deployment's
  reported `max_output_tokens` (or a local override) whole, capped at `contextWindow` with a floor of
  1024. pi puts `max_tokens` on the wire verbatim, and the gateway was measured answering `200` for
  `max_tokens = 1048576` on a 1M window with an 8k prompt already in it, so what the gateway reports
  is what pi asks for: `qwen4-35b-a3b` 1 048 576, `qwen3.8-flash-next` 262 144, the two 128K
  deployments 131 072. If a deployment ever answers a context-length `400` late in a long session,
  that measurement is what broke; pin a smaller `maxTokens` for that id in
  `~/.pi/agent/settings/pi-isisllm.json`.
- The ISIS gateway now vouches for image input itself: `/v1/model/info` reports
  `model_info.supports_vision: true` for `qwen3.8-flash-next` and `qwen4-35b-a3b` (the admins set
  the flag, which is the recommended fix for every client) and still `null` for the text-only ids,
  so `/isisllm status` now reads
  `image input: 2/4 · model/info: image input reported for 2/4 model(s)`. The README and
  `AGENTS.md` describe the measured state, and `presets.json` keeps the hand-probed verdicts as the
  fallback for gateways that say nothing.

## 0.2.0

### Added

- **Image (vision) ingestion, driven by what the gateway reports.** A model is registered with
  `input: ["text", "image"]` — which is what makes pi attach images to a request — when the gateway
  says it can read them. Precedence is your settings override, then whatever the gateway reported,
  then `presets.json`, then text-only. Capability flags are read from the `GET {baseUrl}/models`
  entry (`supports_vision`, `supports_image_input`, or an `input_modalities` list containing
  `image`) and, when it carries none, from a best-effort `GET {baseUrl}/model/info`; deployments
  behind one model id are merged conservatively, so a single text-only deployment keeps the id
  text-only.
- The capability probe never fails a refresh: a locked (403), missing, or HTML-answering
  `{baseUrl}/model/info` degrades to "no capability data" and the model list is unaffected. Only
  the capability flags are read from that payload, and turn it off entirely with
  `"capabilities": "off"` in `~/.pi/agent/settings/pi-isisllm.json`.
- Opt-in `"capabilities": "probe"` for gateways that cannot answer the question — custom
  deployments report `supports_vision: null` because their names are not in LiteLLM's cost map. For
  every model nobody vouched for it sends one completion with a 1×1 PNG and a one-token budget and
  reads the reply: accepted means image-capable, a refusal naming images/multimodal means text-only,
  anything else (auth, rate limit, timeout, an unrelated 400) is treated as no verdict. At most
  three in flight, never for excluded ids, never able to fail a refresh, and it outranks
  `presets.json` in both directions because deployments are reconfigured without anyone editing this
  repo. The default `"auto"` sends no completions.
- `/isisllm models` gained an `images` column; `/isisllm status` and `/isisllm doctor` report how
  many models accept images and how that was decided (`image input: 1/4 · model/info reported no
  capability flags`), so a text-only model is explainable instead of mysterious.

### Notes

- Nothing is guessed from a model id: an unreported modality stays `"text"`, because a false "yes"
  lets pi attach an image the gateway rejects with a 400 mid-task.
- Verified against the live gateway on 2026-11-03: it reports `supports_vision: null` for every
  model (those ids are not in LiteLLM's cost map), so the capability flags come from nowhere and
  the curated metadata decides. `qwen3.8-flash-next` is now served by a multimodal engine (it names
  the colour of a solid square) and is curated as `["text", "image"]`; `qwen3.8-27b`
  (`At most 0 image(s) may be provided`) and `qwen3-coder-next` (`is not a multimodal model`) stay
  text-only. Declaring `model_info: {supports_vision: true}` in the LiteLLM config makes the
  gateway itself vouch for a model, which this extension then prefers over its presets.

## 0.1.1

### Fixed

- Enable Pi's native `x-session-id` affinity for ISIS Chat Completions models, including newly
  discovered ids, so LiteLLM can reuse the same vLLM prefix cache across conversation turns.
  Existing compatibility metadata and explicit per-model overrides are preserved.
- Document gateway requirements, cached-catalog refresh, shared-key isolation, and the different
  compatibility configuration used by Pi's Responses API.
- Add request-level regression coverage using Pi's native stream path and in-memory conversations.

### Changed

- Removed the persistent startup status widget; startup model discovery now stays silent when it
  succeeds and emits a warning notification only when the API key is missing or the refresh fails.

## 0.1.0 - initial release

### Added

- Registers the `isisllm` provider with Pi at runtime; no `models.json` entry is required.
- Live model discovery from the gateway's OpenAI-compatible `GET /v1/models` endpoint. The catalog
  is live-only: exactly the ids the gateway reports, and Pi caches that list in
  `~/.pi/agent/models-store.json` so offline startup still lists the last known live set. On a
  machine with no cache yet, the extension makes one bounded live call while loading so `--model`
  and `--list-models` work immediately; `/isisllm status` labels the catalog `live`, `cached` or
  `none`.
- Curated metadata (name, `reasoning`, token fallbacks) for `qwen3-coder-next`,
  `qwen3-coder-next-4bit`, `qwen3.8-27b` and `qwen3.8-flash-next`; metadata only — any other model
  the key can see is registered with safe defaults and labelled `(unverified)`.
- Token limits follow the gateway: reported `max_input_tokens`/`max_output_tokens` win over the
  bundled presets, clamped so `maxTokens` never exceeds half the context window.
- Authentication through `ISISLLM_API_KEY` (preferred) or a key stored with `/login` →
  `ISIS LLM`, which writes to Pi's own `auth.json`.
- `/isisllm` command with `status`, `models`, `refresh` and `doctor` subcommands.
- Optional local overrides in `~/.pi/agent/settings/pi-isisllm.json` for base URL, exclusions and
  per-model metadata.
- Licensed AGPL-3.0-or-later; every source file carries its SPDX header.
