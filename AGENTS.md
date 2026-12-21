# AGENTS.md — working in this repo

## What this is

`pi-isisllm` is a pi package (a provider extension, no build step) that registers the ISIS LLM
LiteLLM gateway as a model provider. The model list comes from the gateway's OpenAI-compatible
`GET /v1/models` at runtime, merged with curated defaults from `presets.json`. The extension
deliberately **does not write `~/.pi/agent/models.json`** — users are expected to *delete* their
`isisllm` block, because `models.json` layers above extension providers and would shadow discovery.
Distribution is from git (`github.com/Pasarus/pi-isisllm`), never npm.

## Architecture map

```
index.ts      extension factory: createProvider(...) → pi.registerProvider(provider)
              · live-only catalog: cold-start seed, then each refresh replaces it wholesale
              · deferred, retried, fire-and-forget refresh on session_start (pi boots cache-only)
              · warning notification on refresh failure + /isisllm [status|models|refresh|doctor]
   ├─ auth.ts        ApiKeyAuth: env var first, then the /login credential; masked login()
   ├─ discovery.ts   fetchGatewayModels(): GET {baseUrl}/models + error classification
   │                 fetchGatewayCapabilities(): best-effort GET {baseUrl}/model/info
   │                 probeImageSupport(): opt-in POST {baseUrl}/chat/completions capability probe
   │                 discoverModels(): key resolution → fetch → metadata → in-memory state
   ├─ metadata.ts    pure functions: toPiModel(), buildModels(), resolveInput(), buildDecisionModels()
   │                 live token limits + gateway image capability → preset metadata → local
   │                 overrides, + clamping
   └─ presets.json   metadata for known ids + defaults, exclude/reasoning/thinkingFormat patterns,
                     decisions (curated System One classifier ids)
systemone.ts  self-contained System One classifier client (POST {baseUrl}/systemone) — pi does not
              expose its canonical classifier implementation to extensions; text-only, single
              attempt, error ClassifierResult instead of throws
config.ts     env + ~/.pi/agent/settings/pi-isisllm.json + presets → IsisllmConfig
types.ts      shared shapes (no runtime imports beyond pi types)
test/         vitest suites + fixtures/models.json, fixtures/model-info.json (captured real responses)
```

Caching belongs to pi, not to us: `createProvider({ fetchModels })` restores the persisted catalog
from `~/.pi/agent/models-store.json`, skips the fetch when `allowNetwork` is false, and publishes
**and persists** whatever `fetchModels` returns. Never hand-roll a cache here. `discovery.ts` keeps
only an in-memory `DiscoveryState` (last attempt, count, source, error, capability note) for the
status command.

## Commands

```bash
npm install              # dev deps only (pi packages are peer deps, provided by the host)
npx tsc --noEmit         # types
npx vitest run           # unit tests, no network
npx biome check .        # format + lint (biome check . --write to fix)
pi -e ./ --list-models   # live catalog (needs a key; one bounded fetch on a cold cache)
pi -e ./ -p "reply with OK" --model isisllm/qwen3-coder-next   # real round trip
```

Isolate your real config when testing install/auth behaviour:
`PI_CODING_AGENT_DIR=$(mktemp -d) pi -e ./ --list-models`. pi's persisted catalog is
`$PI_CODING_AGENT_DIR/models-store.json` — delete it to test cold start, or write an entry to
simulate an offline start with a stale catalog (that is how to watch a retired model disappear).

`/isisllm` needs a TTY. Drive the real TUI from a script with `script`(1) — sleep
long enough for the deferred refresh, then feed keystrokes:

```bash
D=$(mktemp -d)
( sleep 8; printf '/isisllm doctor\r'; sleep 5; printf '/exit\r'; sleep 2 ) \
  | PI_CODING_AGENT_DIR=$D timeout 40 script -qec "pi -e ./" /dev/null 2>&1 \
  | tr -d '\r' | grep -a "ISIS LLM\|- "
```

To exercise discovery without touching the gateway, point `ISISLLM_BASE_URL` at a throwaway server
that answers `GET /v1/models` with `{"data":[{"id":…}]}`, `GET /v1/model/info` with per-deployment
`supports_vision` flags, and honours any Bearer token:

```bash
cat > /tmp/fakegw.mjs <<'JS'
import { createServer } from "node:http";
const models = {
  data: [
    { id: "qwen3-coder-next", max_input_tokens: 131072, max_output_tokens: 131072 },
    { id: "zzz-live-only", max_input_tokens: 65536, max_output_tokens: 8192 },
  ],
};
const info = {
  data: [
    { model_name: "zzz-live-only", model_info: { supports_vision: true } },
    { model_name: "qwen3-coder-next", model_info: { supports_vision: false } },
  ],
};
createServer((req, res) => {
  if (!(req.headers.authorization ?? "").startsWith("Bearer ")) {
    res.writeHead(401, { "content-type": "application/json" });
    return res.end('{"error":"no key"}');
  }
  const path = new URL(req.url, "http://x").pathname;
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(path === "/v1/model/info" ? info : models));
}).listen(8731, "127.0.0.1");
JS
node /tmp/fakegw.mjs &
ISISLLM_BASE_URL=http://127.0.0.1:8731/v1 ISISLLM_API_KEY=x PI_CODING_AGENT_DIR=$(mktemp -d) \
  pi -e ./ --list-models   # two ids, never the presets; zzz-live-only shows images=yes
```

Tests that unset an env var use `delete process.env.X` (assigning `undefined` would store the
string `"undefined"`), which is why `performance/noDelete` is off for `test/**` in `biome.json`.

## Invariants — read before changing anything

- **Never write or migrate `models.json`** (or `auth.json`). The only file access allowed is
  read-only: `presets.json`, the settings file, and the shadow check in `readModelsJsonShadow()`.
- **Never log, echo, or notify an API key.** Keys may only be requested through pi's
  `interaction.prompt({ type: "secret" })`, and only the *source label* (`ISISLLM_API_KEY` /
  `stored credential`) may reach a UI string. `discovery.ts` additionally redacts the key from any
  message built from a response body.
- **Provider id stays `isisllm`.** Existing sessions, `--model isisllm/...`, and `ISISLLM_API_KEY`
  all depend on it. Display name is `ISIS LLM`.
- **The catalog is live-only: exactly what `/v1/models` reported, minus `exclude` matches.** The
  provider starts from the cold-start seed (or nothing) and is then replaced wholesale by each
  refresh, so a retired model disappears on the next refresh. Do not "helpfully" re-add curated
  presets to the registration — a list the user cannot trust is worse than an empty one.
  `presets.json` is metadata only. Offline starts still work because *pi* restores the persisted
  catalog; `modelSource()` labels that state `cached` (vs `live` after our own fetch, `none` when
  nothing has been discovered).
- **`presets.json` never registers a chat model.** Its `models` map only decorates ids the gateway is
  already serving (name, `reasoning`, `input`, token fallbacks). Keep it that way. The one
  exception is the `decisions` section — see the next bullet — which registers classifier-typed
  models, never chat ones.
- **Decision models are curated registrations, and the protocol lives in-repo.** The `decisions`
  section of `presets.json` lists the gateway's System One ids (`nemotron-3.5-decision-8b` today).
  Each id is excluded from the chat catalog unconditionally (they generate no text) and registered
  on the provider as `type: "classifier"`, `api: "typesafe-system-one"` models; they ride every
  discovery refresh alongside the live chat models. The classifier implementation is
  `systemone.ts`, not pi's: pi's virtual-module surface for extension imports exposes no `/api/*`
  subpaths and its extension view exports no classifier factory, but `composeModelProvider()`
  uses whatever `classifiers` map an extension supplies, verbatim. Deliberate simplifications,
  all safe for a self-hosted text-only decision model: no image formats, single attempt (the
  caller's breaker/defer is the retry policy), error `ClassifierResult` instead of throws, usage
  reported unpriced. If a vision decision model is ever curated, the image formats must be added
  to `systemone.ts` first — it refuses images on text-only models.
- **Token limits follow the deployment.** `contextWindow`/`maxTokens` resolve as settings override →
  gateway `max_input_tokens`/`max_output_tokens` → preset fallback → bundled defaults, because
  deployments get bumped without anyone editing this repo. The completion budget is then capped at
  the window (see below). Every other field keeps the ordinary defaults → preset → override order —
  except `input`, see the next bullet.
- **Image input comes from the gateway, never from a guess.** `resolveInput()` in `metadata.ts`
  resolves as settings override → what the gateway reported → preset → `["text"]`. Capability data
  is read from the `/v1/models` entry (`supports_vision`, `supports_image_input`, or a modality list
  containing `image`) and otherwise from the best-effort `{baseUrl}/model/info` probe, merged
  conservatively across deployments (any `supports_vision: false` vetoes the model id, because
  LiteLLM may route there). Reasons to keep it this way: pi only attaches images when
  `model.input` includes `"image"`, and a false "yes" makes the gateway reject the turn with a 400
  mid-task — so an unknown modality stays text-only. Do not add id-pattern guessing; if the gateway
  cannot report a capability, `capabilities: "probe"` measures it instead (two bullets down).
- **The `model/info` capability call must never fail discovery.** `fetchGatewayCapabilities()`
  catches everything (403, HTML SPA, non-JSON, timeout, abort) and returns `{}` plus a one-line
  note that `DiscoveryState.capabilities` carries for `/isisllm status` / `doctor`. It runs
  concurrently with the model list, so it adds no wall-clock time, and `settings.capabilities: "off"`
  skips it. Never surface anything from that payload but the flags: `litellm_params.api_base` holds
  internal hostnames.
- **`capabilities: "probe"` is the only active measurement, and it is opt-in.** Default `"auto"`
  never posts a completion. When it is on, `probeImageSupport()` sends one 1-token completion with a
  1×1 PNG per model that has **no** verdict from `/v1/models` or `/model/info` (excluded ids are
  never asked), `PROBE_CONCURRENCY` at a time, each under the run's deadline. Only a 400/404/422
  whose body mentions image/multimodal/vision/modality counts as "text-only"; a 401/429/500 or an
  unrelated 400 yields *no verdict*, never a guess. Probe verdicts join the gateway band, so they
  outrank `presets.json` in both directions — intentional, because deployments get reconfigured
  under us (that is how `qwen3.8-flash-next` was found). Like the endpoint call it can never fail
  discovery; it does lengthen a cold start by up to `timeoutMs`.
- **No network in the extension factory, and never await the startup refresh.** pi starts the model
  runtime with `allowModelNetwork: false`; `session_start` triggers the network refresh
  unawaited with its own deadline so a dead gateway cannot stall boot. The refresh is deliberately
  delayed (750 ms) and retried once, because pi aborts an in-flight provider refresh whenever
  another pass starts for the same provider — including the cache-only passes it fires around
  startup and on session events. Any immediate refresh you add will be silently cancelled; its
  result surfaces as `model discovery was cancelled`. Refresh timers are `unref()`d so a print-mode
  run can still exit. And never await it *in a mode that is about to run a model*: a forced refresh
  in flight while `pi -p` resolves its model makes the run print **nothing at all** (verified).
- **The only factory-time network call is the cold-start seed.** pi resolves `--model` and renders
  `--list-models` *before* `session_start`, so a live-only provider would answer "Model not found"
  on a fresh machine. `hasCachedIsisllmCatalog()` (a read of `~/.pi/agent/models-store.json`) gates
  one bounded `discoverModels({ timeoutMs: SEED_TIMEOUT_MS })` whose result becomes the provider's
  initial `models`. Once pi has a cached catalog the call never happens again; without a key it is
  skipped, and a failure just leaves the catalog empty.
- **Never dereference a captured `ctx` after an `await`.** pi throws (`This extension ctx is
  stale …`) once the session is replaced or a print run ends, and an escaped rejection from an
  unawaited task takes the process down. Copy `ctx.modelRegistry` / `ctx.ui` into `Services`
  (`servicesOf`) before the first await, and swallow the rest.
- **Report registered models, not `getAvailable()`.** pi hides models whose provider has no usable
  credentials, so `getAvailable()` reads "0 models" while the user is still signing in. `/isisllm`
  counts `provider.getModels()` and adds a `N/M selectable right now` note instead.
- **Pass the signal to every fetch.** `RefreshModelsContext.signal` is always present; our own
  `AbortController` deadline wraps it in `discovery.ts`/`index.ts`.
- **`maxTokens` is what LiteLLM offers, capped at `contextWindow`** (`clampMaxTokens`, floor 1024).
  pi sends `max_tokens` verbatim — it reserves nothing for the prompt — and deployments report
  `max_output_tokens == max_input_tokens == contextWindow`, so the reported number is used whole.
  Measured 2026-12-10: the gateway answers `200` for `max_tokens = 1048576` on a 1M window with a
  prompt already inside it. If a deployment starts answering a context-length `400` on long turns,
  that measurement is what broke — users pin a smaller `maxTokens` in their settings file meanwhile.
- **Unknown ids keep the `(unverified)` name suffix.** `index.ts` derives curated/unverified counts
  from that suffix — don't rename it casually, and don't strip it in overrides without a reason.
- **Every `.ts` file starts with the two SPDX lines** (`AGPL-3.0-or-later`, copyright Samuel
  Jones). New files must carry them; `LICENSE` is verbatim FSF text — never edit it.
- **No runtime `dependencies`, no build step.** pi loads the `.ts` files with jiti; imports use
  `.js` specifiers (NodeNext style) and `import type` for types, which is what keeps `tsc` and
  jiti both happy.
- **Conversation affinity uses pi's own session id.** All models built here are `isisllm`
  `openai-completions` models. Default `compat.sendSessionAffinityHeaders` to `true` and
  `compat.sessionAffinityFormat` to `"openrouter"` before merging curated/local compatibility,
  so pi sends `x-session-id` and explicit overrides still win. Never derive affinity from an API
  key or generate a replacement UUID. Pi omits these headers with `cacheRetention: "none"`.
  Responses uses `sessionAffinityFormat` alone; this extension does not register that API.
- **Stream path is pi's own** (`api: openAICompletionsApi()`). Don't add a custom `streamSimple`
  unless the gateway stops being OpenAI-compatible.

## Adding or fixing a model

1. Confirm the id and token limits: `curl -H "Authorization: Bearer $ISISLLM_API_KEY" $ISISLLM_BASE_URL/models`.
   If the gateway does not report the id, nothing added here will make it appear — the catalog is
   live-only.
2. Add an entry to `presets.json` → `models`:
   - `name` — label in `/model` (no `(unverified)` suffix; curated entries don't get one).
   - `reasoning` — true only if the model actually emits reasoning/thinking output.
   - `input` — usually leave it alone: what the gateway reports wins over this entry (see the
     `input` invariant). Write `["text"]` to record a verified text-only deployment; add `"image"`
     only when the gateway vouches for it or you verified an image request succeeds.
   - `contextWindow` / `maxTokens` — fallbacks only: the gateway's reported limits win, so these are
     what users get when `/v1/models` omits them. `maxTokens` may go up to `contextWindow`.
   - `compat.maxTokensField` — `"max_tokens"` for vLLM/LiteLLM (`max_completion_tokens` is rejected).
   - `compat.thinkingFormat` — chat-template dialect used to toggle thinking, e.g.
     `"qwen-chat-template"`; omit for models pi can auto-detect.
   - Optional `thinkingLevelMap` to map pi's levels onto provider values.
3. If the id looks non-chat but shouldn't be excluded, add a `models` entry (curated and
   overridden ids bypass `exclude`), or adjust `exclude`.
4. For a **System One decision model** (typed questions, probabilities, no generated text), add an
   entry to `presets.json` → `decisions` instead: `{ "id", "name"?, "contextWindow"? }`. It is
   excluded from the chat catalog automatically and registered as a pi classifier model; no
   `models` entry, and no gateway-side change beyond serving the id.
5. Add/adjust a case in `test/metadata.test.ts`, update `CHANGELOG.md`, and bump `package.json`
   `version` in the same commit.
6. Local-only experiment instead of a PR: put the same metadata under `models` in
   `~/.pi/agent/settings/pi-isisllm.json`.

## Gateway gotchas

- Paths under `/v1/` answer JSON; the bare admin paths (`/model/info`, `/v2/model/info`,
  `/model/group`, `/health/readiness`, …) are swallowed by the Open WebUI SPA and return **HTML
  with status 200**, which is why a wrong base URL must be detected by content type, not status
  code. `GET {baseUrl}/model/info` therefore works (`{ data: [{ model_name, litellm_params,
  model_info }] }`) even though `/model/info` does not.
- No key → `401`. A key that can chat but not list models also fails here — surface it as an
  auth error; pi keeps showing whatever it had cached. Our virtual key is restricted to
  `llm_api_routes` yet is allowed to call `/v1/model/info` today (verified 2026-11-03); that is a
  LiteLLM permission that could change, hence the graceful degradation.
- `max_output_tokens` frequently equals the context window, and pi sends it verbatim (see the
  `maxTokens` invariant), so a full-window budget is normal here. Some models report no limits at all.
- `/v1/models` carries **no** capability data: no reasoning flag, no modalities, no cost. Cost is
  always `0` here. `{baseUrl}/model/info` *does* carry `supports_vision`, but it is `null` for
  custom vLLM deployments whose upstream ids are not in LiteLLM's cost map — measured on the ISIS
  gateway on 2026-11-03 **every flag was `null`, so nothing there made a model image-capable**; the
  admins have since set it, and 2026-12-10 measures `supports_vision: true` for
  `qwen3.8-flash-next` and `qwen4-35b-a3b` with `null` still for `qwen3-coder-next` /`qwen3.8-27b`.
  `presets.json` keeps what was probed by hand (`qwen3.8-flash-next` on a multimodal engine,
  `qwen3.8-27b` and `qwen3-coder-next` refusing image content, `qwen4-35b-a3b` accepting a 1×1 PNG
  and emitting `reasoning_content` that `chat_template_kwargs {enable_thinking: false}` silences).
  Deployments get reconfigured under us — flash-next
  answered `At most 0 image(s) may be provided` and then `200` on the same payload minutes apart,
  once the admin enabled images — so re-probe before trusting a stored verdict, and prefer asking
  the admins to set `model_info.supports_vision` in the LiteLLM config, which every client then sees.
- A model that "does not appear" is almost always the gateway, not this extension: `/v1/models`
  lists only what *this key* may see, so check that endpoint with the key first (see *Commands*
  above). A routing probe cannot tell you more: chatting to an
  undeployed id and to a deployed-but-disallowed id both answer
  `403 The requested model '…' is not available for this API key, or the model name is invalid`
  (measured 2026-12-10, when `qwen4-35b-a3b` only appeared after the key's model access was fixed).
  To prove the pipeline itself works, serve the id from the fake gateway below.
- pi composes `~/.pi/agent/models.json` *above* this provider (`composeModelProvider` →
  `applyModelsJson`): same-id entries replace the discovered definitions, and extra ids are
  appended — so a stale block can pin `baseUrl`/`compat`/token limits and resurrect retired models.
  A native provider cannot overrule that layer (only the legacy object-form
  `pi.registerProvider(name, { models })` replaces the whole list, and it would cost us
  `fetchModels` plus native `/login`), which is why `readModelsJsonShadow()` only warns.

## Release / distribution

CI (`.github/workflows/ci.yml`) is typecheck + `biome check .` + `vitest run` on Node 22 with
`npm ci`, so a stale `package-lock.json` or a lint failure blocks the merge. `.github/dependabot.yml`
opens weekly npm PRs (minor+patch grouped, majors separate — majors can break the pi peer
dependency, so read them) and monthly GitHub Actions PRs.

Ships from git, not npm:

1. Update `CHANGELOG.md` under a `## X.Y.Z` heading and set the same `version` in `package.json`
   in the same commit (pi shows package changelogs by version).
2. `git tag vX.Y.Z && git push origin main --tags`.
3. Users install with `pi install git:github.com/Pasarus/pi-isisllm` (optionally `@vX.Y.Z` to pin);
   `pi update --extensions` reconciles.
4. Verify the tag actually installs into a clean agent dir:
   `PI_CODING_AGENT_DIR=$(mktemp -d) pi install git:github.com/Pasarus/pi-isisllm@vX.Y.Z`.

## Requirements for code changes

Only run the checks that the changed files make relevant — a `.md`-only change needs none of them.
When you touch TypeScript, `presets.json`, or config, before calling the change done:

1. `npx tsc --noEmit`, `npx biome check .`, `npx vitest run` — all three, clean, no new skips.
2. Add or update a Vitest case for any behaviour change; the suites are pure (no network), so
   new logic belongs in `metadata.ts`/`discovery.ts` behind injectable `fetchImpl`/`env`.
3. If the change is user-visible, update `README.md` (and its Troubleshooting table), then
   `CHANGELOG.md` and `package.json` `version` in the same commit.
4. Anything touching startup, the catalog, or credentials: run the manual checks under *Commands*
   against the fake gateway as well as the real one. Unit tests cannot see pi's refresh races or
   the live-only catalog.

## General working practices

- Prefer the `read` tool over `sed`/`cat` for files, and `edit`/`write` over shell `sed -i` or
  heredocs. The permission policy in this workspace denies `sed`/`rm -rf` one-liners on purpose.
- Never write outside the repo: no `~/.pi/agent/models.json`, no `auth.json`, no editing the user's
  settings file. Ask the user before touching their own config, and take a timestamped backup.
- Never `git push`, tag, or create a repo without an explicit go-ahead, and do not add
  `Co-Authored-By` model trailers to commits in this repo.
- If a task is ambiguous — does this belong in `presets.json` or the settings file, should a model
  be excluded, does a pi API behave the way I assume — ask, or read pi's `dist/` source for the
  answer. Do not guess and ship.

## Keeping this document up to date

If a change makes anything here wrong — a new invariant, a renamed file, a changed command, a new
pi version whose refresh/registration behaviour differs, a new CI workflow or Dependabot group —
fix this file in the same commit. Stale agent docs are worse than none.

## Licence

AGPL-3.0-or-later (`LICENSE` is the verbatim FSF text, `package.json` carries the SPDX id, every
source file has the two header lines). pi is MIT and only an optional peer dependency, so it is
not relicensed and no pi source is redistributed. If you vendor code from elsewhere, check its
licence is compatible with AGPL (MIT/Apache-2.0 yes, GPL-incompatible or proprietary no).
