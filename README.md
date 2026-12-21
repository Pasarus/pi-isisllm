# pi-isisllm

A [pi](https://github.com/badlogic/pi-mono) package that registers the **ISIS LLM** LiteLLM gateway
as a model provider — including live model discovery — so no one has to hand-maintain a
`models.json` block again.

```bash
pi install git:github.com/Pasarus/pi-isisllm
```

Then give pi a key (either way):

```bash
export ISISLLM_API_KEY=...          # in ~/.bashrc / your shell profile
```

or start `pi`, run `/login`, pick **ISIS LLM**, then **Sign in with an API key**, and paste the key
— pi stores it in `~/.pi/agent/auth.json` (masked input, managed by `/logout`).

After that `--model isisllm/qwen3-coder-next`, the `/model` picker, and everything else work.
There is **no `models.json` involved**: this extension registers the provider at runtime, and pi
caches the discovered catalog itself.

The catalog is **live-only**: it is exactly what `GET {baseUrl}/models` reports. A model the
gateway retires disappears on the next refresh, and `presets.json` only decorates the ids that are
actually being served — it never puts a model on the list.

pi caches each discovered list in `~/.pi/agent/models-store.json` and restores it on the next
startup (offline included). On a machine that has never discovered anything, the extension makes
one bounded live call while it loads, so `--model isisllm/...` and `--list-models` work out of the
box instead of erroring with "Model not found".

## Requirements

- pi `>= 1.5.0` (uses the native `pi.registerProvider(provider)` overload and provider `auth`).
- Node `>= 20`. No build step, no runtime dependencies — pi loads the TypeScript directly.

## Install

```bash
pi install git:github.com/Pasarus/pi-isisllm            # latest default branch
pi install git:github.com/Pasarus/pi-isisllm@v0.1.0     # pinned release
pi remove git:github.com/Pasarus/pi-isisllm             # uninstall
pi update --extensions                                  # update all git packages
```

Try it without installing (development): `pi -e ./ --list-models`.

## Remove your old `models.json` block

If `~/.pi/agent/models.json` still contains an `isisllm` entry, **delete that block** (or the whole
file if it only held this provider). `models.json` is applied *above* extension-registered
providers: its entries replace same-id models discovered live (pinning `baseUrl`, `compat` and
token limits to whatever was written down) and its extra ids keep showing up even after the
gateway retires them. An extension cannot overrule that layer — pi puts user config on top — so
deleting the block is the only way to get a purely live list.

`/isisllm status` and `/isisllm doctor` warn while such a block exists, and tell you the file path.
The extension never reads or rewrites `models.json` beyond that read-only check.

## What you get

| | |
|---|---|
| `/model` | exactly the models your key can see on the gateway right now, discovered live |
| `/isisllm` | base URL, key source, curated/unverified counts, image-input verdicts, last refresh, last error |
| `/isisllm models` | table of registered models with `reasoning`, `images`, window, `thinkingFormat`, `maxTokensField` |
| `/isisllm refresh` | force a network refresh now and report what changed |
| `/isisllm doctor` | key, `models.json` shadowing, settings file, live endpoint probe, and how image input was decided |

Models are discovered from `GET {baseUrl}/models` shortly after the session opens (quiet on
success, warning notification if the key is missing or the refresh fails). pi persists the
result in `~/.pi/agent/models-store.json` and restores it on the next cache-only startup, so offline
starts still list the last known live set — `/isisllm status` labels that `cached`, versus `live`
once a fresh fetch has landed, and `none` when nothing has been discovered yet.

## How models are described

`presets.json` supplies **metadata only** — display name, `reasoning`, input modalities and token
fallbacks for ids this extension knows about. It never registers a model by itself: an id appears
only when the gateway reports it. Any other reported id is registered with conservative defaults
and the display name suffix `(unverified)`:

| Field | Curated model | Unknown model |
|---|---|---|
| `reasoning` | from preset | pattern match (`qwen3`, `qwen4…`, `deepseek`, `r1`, `-thinking`, `gpt-5`, …) |
| `input` | your override, else what the gateway reported, else preset | your override, else what the gateway reported, else `["text"]` |
| `contextWindow` | gateway `max_input_tokens`, else preset, else `131072` | gateway `max_input_tokens`, else `131072` |
| `maxTokens` | gateway `max_output_tokens`, else preset, else `16384` | gateway `max_output_tokens`, else `16384` |
| `cost` | `0` | `0` (the gateway bills nothing through pi) |
| `compat.maxTokensField` | `max_tokens` | `max_tokens` (vLLM/LiteLLM reject `max_completion_tokens`) |
| `compat.thinkingFormat` | from preset | `qwen-chat-template` for `qwen*`, `deepseek` for `deepseek*`, otherwise auto-detected |

Token limits follow the gateway, curated preset or otherwise: whatever `/v1/models` reports for an
id wins, and the preset numbers are only the offline / silent-endpoint fallback, so a deployment
bumped to a bigger window needs no code change. `maxTokens` is the completion budget the deployment
offers — LiteLLM's `max_output_tokens`, used whole — capped at `contextWindow` and floored at 1024.
pi sends `max_tokens` verbatim and the gateway takes a full-window budget: `200` for
`max_tokens = 1048576` on a 1M window with a prompt already inside it (measured 2026-12-10), so
`qwen4-35b-a3b` gets its whole 1 048 576. A `settings/pi-isisllm.json` override outranks the gateway
for both fields, and it is also the fix if a deployment ever starts rejecting a full-window budget:
pin a smaller `maxTokens` there.

### Conversation affinity and prefix caching

Every Chat Completions model registered by this extension defaults to
`compat.sendSessionAffinityHeaders: true` and `compat.sessionAffinityFormat: "openrouter"`.
Pi sends `x-session-id` with its existing conversation UUID; the extension adds no custom HTTP
handling and generates no identifiers. This applies to the `isisllm` provider, including newly
discovered models, and leaves other providers alone. Per-model compatibility overrides still win.

LiteLLM must enable `session_affinity` for the model group. With `least-busy` routing, new
conversations can be assigned independently while subsequent turns reuse the chosen vLLM replica
and its prefix cache. A shared team API key authenticates requests; it is not the affinity ID.
Different conversations have different IDs but may still be assigned to the same replica.
Affinity is best effort: expiry, failover, replica restarts and cache eviction can reduce reuse.
The measured benefit depends on the cached prefix and load; affinity alone does not guarantee a
particular latency.

Verified with Pi 1.5.0 and its
[model compatibility documentation](https://github.com/earendil-works/pi/blob/v1.5.0/packages/coding-agent/docs/models-configuration.md).
Pi omits affinity headers when `cacheRetention: "none"` or no `sessionId` is supplied.
After upgrading, run `/isisllm refresh` so Pi replaces older cached model metadata; remove any
shadowing `isisllm` block from `models.json`.

This extension currently registers only `openai-completions`. Pi's `openai-responses` API uses
`compat.sessionAffinityFormat: "openrouter"` alone to send `x-session-id`; it does not use the
Chat Completions `sendSessionAffinityHeaders` switch. Do not copy both flags into Responses models.

The `qwen3.8-27b` context fallback is 131072 tokens, matching the deployed vLLM
`--max-model-len`. Gateway-reported limits and explicit settings overrides retain their existing
precedence.
### Images and vision models

pi only attaches an image to a request when the model advertises `input: ["text", "image"]`. This
extension never guesses that: it comes from what the gateway itself reports, in this order

1. your `models.<id>.input` in `~/.pi/agent/settings/pi-isisllm.json`,
2. **whatever the gateway reported** — capability flags on the `GET {baseUrl}/models` entry
   (`supports_vision`, `supports_image_input`, or an `input_modalities` list containing `image`),
   else the `supports_vision` flags of the deployments behind that id in `GET {baseUrl}/model/info`,
3. `presets.json`,
4. `"text"`.

So a deployment the gateway says it can serve images to becomes image-capable in `/model` with no
edit here, and one the gateway says it *cannot* stays text-only even if a preset says otherwise.
When nobody says anything, the model is text-only: a wrong "yes" lets pi attach an image that the
gateway then rejects with a 400 in the middle of your task, which is worse than a model you can opt
into yourself.

Two things worth knowing about `{baseUrl}/model/info`:

- A model id can sit behind several deployments. The answer is conservative — if **any** deployment
  reports `supports_vision: false`, the id is text-only, because LiteLLM may route your request to
  that one.
- The call is best-effort and runs next to the model list. An older gateway, a key that is not
  allowed to call it, or Open WebUI answering with its SPA just means "no capability data" —
  discovery still succeeds. Nothing from that payload except the capability flags is ever shown;
  it contains internal `api_base` hostnames. Set `"capabilities": "off"` in the settings file to
  skip the call entirely.

**When the gateway cannot tell you — probe mode.** A custom deployment (a vLLM engine whose model
name is not in LiteLLM's cost map) answers `supports_vision: null`, so nothing reports its
capability — still the case for `qwen3-coder-next` and `qwen3.8-27b` on the ISIS gateway. Set
`"capabilities": "probe"` to
have the extension measure it instead: for every model nobody vouched for it sends one completion
with a 1×1 PNG and a one-token budget and reads the answer — accepted means image-capable, a refusal
that mentions images/multimodal means text-only, anything else (auth, rate limit, timeout, an
unrelated 400) means *no verdict* and the presets decide. It costs one minimal completion per
unknown model per refresh, at most three in flight, and a cold start can then take up to
`timeoutMs` longer. It deliberately outranks `presets.json` in both directions, because a
deployment gets reconfigured without anyone editing this repo; the default `"auto"` never sends one.

`/isisllm status` and `/isisllm doctor` report both halves: how many registered models accept
images and what the endpoint said. On the ISIS LLM gateway today that is
`image input: 2/4 · model/info: image input reported for 2/4 model(s)` — the admins set
`supports_vision: true` for `qwen3.8-flash-next` and `qwen4-35b-a3b` and leave it null for the two
text-only ones (`qwen3.8-27b` answers `At most 0 image(s) may be provided`, `qwen3-coder-next`
answers `is not a multimodal model`). On a gateway that volunteers nothing the same line reads
`image input: 1/4 · model/info reported no capability flags`, and `presets.json` is what decides.
In `"probe"` mode it explains itself:
`image input: 1/4 · model/info reported no capability flags · probe: 1/3 probed model(s) accept images`
— four asked, three verdicts, the fourth refused for a reason that says
nothing about modalities (`Invalid model name`), so it was left to the presets rather than guessed.

If your gateway starts declaring the capability — `model_info: {supports_vision: true}` in the
LiteLLM config is the way to do it for every client, not just pi — the gateway's word takes over
with no change here. If instead the gateway is wrong, pin it yourself:

```json
{ "models": { "qwen3-vl-32b": { "input": ["text", "image"] } } }
```

### Decision models

Some gateway deployments are not chat models at all: System One decision models (Jev class) read a
state and typed questions and return option probabilities — they generate no text, so selecting one
in `/model` and chatting with it would fail. The extension keeps them out of the chat catalog and
registers them as pi **classifier** models instead, on the same `isisllm` provider and with the
same credentials.

Which ids are decision models is curated in `presets.json` under `decisions`:

```json
{ "decisions": [ { "id": "nemotron-3.5-decision-8b", "name": "Nemotron 3.5 Decision 8B", "contextWindow": 131072 } ] }
```

Each entry is excluded from discovery's chat catalog unconditionally (even if it also carries chat
metadata) and surfaces as a `type: "classifier"`, `api: "typesafe-system-one"` model, so anything
that judges through pi's model registry can use it: `findOfType("classifier", "isisllm", <id>)`
resolves the model and `classify()` runs against it — for example as a fast classifier for gating,
triaging or routing decisions. Add an entry
when the platform serves a new decision model; `contextWindow` defaults to
`defaults.contextWindow`.

### Fixing or curating a model without forking

Put an override in `~/.pi/agent/settings/pi-isisllm.json`. This is your layer: it wins over the
gateway's reported token limits and modalities and over `presets.json`, and it survives `pi update`
(unlike the installed copy of `presets.json`, which is repo data and gets overwritten):

```json
{
  "models": {
    "some-new-model": {
      "name": "Some New Model",
      "reasoning": true,
      "input": ["text", "image"],
      "contextWindow": 262144,
      "maxTokens": 32768,
      "compat": { "thinkingFormat": "qwen-chat-template" }
    }
  }
}
```

Curating it in `presets.json` (a PR) is better for everyone else.

## Configuration

Four layers, highest first. An env var always beats the same value written in the settings file, and
settings always beat `presets.json` and the built-in fallbacks:

| Layer | Set it with | Use it for |
|---|---|---|
| 1 · env vars | `ISISLLM_BASE_URL`, `ISISLLM_API_KEY` (or whatever `apiKeyEnv` names) | per-shell and CI overrides — connection and credentials only |
| 2 · settings file | `~/.pi/agent/settings/pi-isisllm.json` | your permanent defaults: base URL, timeout, extra excludes, per-model pins. Survives `pi update` |
| 3 · `presets.json` | a PR to this repo | defaults for everyone. Don't edit the installed copy — `pi update --extensions` overwrites it |
| 4 · built-in fallbacks | `metadata.ts` constants (`131072` window, `16384` output, `max_tokens`) | last resort for an id nobody configured |

Env vars:

| Env var | Purpose | Default |
|---|---|---|
| `ISISLLM_API_KEY` | API key (checked first; falls back to the `/login` credential) | — |
| `ISISLLM_BASE_URL` | Gateway base URL, **must include `/v1`** | `https://isisllm.rl.ac.uk/v1` |

`~/.pi/agent/settings/pi-isisllm.json` (optional), with every key it accepts:

```json
{
  "baseUrl": "https://isisllm.rl.ac.uk/v1",
  "apiKeyEnv": "ISISLLM_API_KEY",
  "timeoutMs": 8000,
  "capabilities": "auto",
  "exclude": ["^test-", "^sandbox/"],
  "models": {
    "some-model": {
      "name": "Some Model",
      "reasoning": true,
      "input": ["text"],
      "contextWindow": 262144,
      "maxTokens": 131072,
      "compat": { "thinkingFormat": "qwen-chat-template", "maxTokensField": "max_tokens" }
    }
  },
  "quietModelsJsonWarning": false
}
```

Per-model entries accept exactly the fields in the table under [How models are described](#how-models-are-described)
(`thinkingLevelMap` also allowed), and they outrank the gateway's reported token limits and input
modalities for that id.
`exclude` patterns are appended to the bundled ones; an id with a `models` entry is never excluded.
`capabilities` (`"auto"` | `"probe"` | `"off"`) decides how image input is learned: ask the gateway
(the default), also measure unknown models with a throwaway completion, or never leave the metadata
alone.

Invalid fields are ignored with a warning shown by `/isisllm status`; the extension still loads.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `401 … not allowed to list models` | Missing/expired key, or a key that may call `/chat/completions` but not `/v1/models`. Re-export `ISISLLM_API_KEY` or `/login` again. pi keeps the last cached catalog meanwhile; with none, nothing is listed until the key works. |
| `returned an HTML page, not JSON` | The base URL is wrong. Open WebUI serves an SPA for unknown paths, so the gateway answers `200` with HTML. `ISISLLM_BASE_URL` must end in `/v1`. |
| No ISIS LLM models in `/model` at all | Nothing has been discovered yet — fresh install, no key, or an unreachable gateway. `/isisllm status` shows `· none · refreshed never`; fix the key/URL and run `/isisllm refresh`. |
| Models listed but no new ones appear | Discovery failed and pi kept the last cached catalog — check `/isisllm status` for the last error, and `/isisllm doctor` for a live probe. |
| `/model` shows no ISIS LLM models, but `/isisllm models` lists them | No credentials yet. pi hides models whose provider has no usable key, so export `ISISLLM_API_KEY` (or `/login`) and they appear. `/isisllm status` shows `N/M selectable right now`. |
| A model disappeared from `/model` | The gateway stopped serving that id — the catalog is live-only, so it goes away on the next refresh. Confirm with `/isisllm models` or `curl -H "Authorization: Bearer $ISISLLM_API_KEY" $ISISLLM_BASE_URL/models`. |
| Newly published model shows up a second after launch | Expected: discovery runs shortly after the session opens and retries once if pi's own refresh passes cancelled it. `/isisllm refresh` forces it immediately. |
| A model you expect is missing | Either its id matches an `exclude` pattern (embeddings, TTS, image models are filtered by default), or the gateway does not show it to *your* key — `/v1/models` only lists what that key may use. Check `/isisllm models` and `curl -H "Authorization: Bearer $ISISLLM_API_KEY" $ISISLLM_BASE_URL/models`; add a `models` entry to un-exclude it (curated and overridden ids are never excluded), otherwise the key needs the model added on the gateway. |
| Model answers but thinking/tools look wrong | It is `(unverified)`: heuristics guessed its capabilities. Set the right `reasoning` / `compat` in the settings file (see above). |
| A decision model is missing from classifier lookups (`findOfType("classifier", "isisllm", …)`) | It must be listed under `decisions` in `presets.json` and served by the gateway. Decision models never appear in `/model` and cannot be chatted with — by design, they generate no text. |
| pi refuses to attach an image, or the gateway answers `At most 0 image(s) may be provided` / `not a multimodal model` | The model is not image-capable. `/isisllm models` shows the `images` column and `/isisllm status` shows what the gateway reported. If the gateway is wrong, pin `"input": ["text", "image"]` for that id in the settings file. |
| A vision model you added is listed as text-only | The gateway does not vouch for it (`supports_vision` absent or `false`, or one deployment behind that id is text-only). `/isisllm doctor` shows the verdict. Curate it in `presets.json`, pin `input` in your settings file, or set `"capabilities": "probe"` to have the extension ask the deployment directly. |
| Token limits or a retired model look wrong | Your `models.json` still defines `isisllm`: those entries override the live ones and linger after retirement. `/isisllm doctor` confirms; delete that block. |
| Long turns start failing with a context-length `400` | `maxTokens` is whatever the gateway reported, capped only at the window, and pi sends it as `max_tokens` without reserving prompt space. A deployment that enforces `prompt + max_tokens ≤ window` would reject it — the ISIS gateway did not on 2026-12-10. Pin a smaller `maxTokens` for that id in the settings file if one starts. |
| Warm turns repeatedly process the full prompt | Run `/isisllm refresh` to replace old cached compatibility metadata, remove a shadowing `isisllm` block in `models.json`, and check per-model affinity overrides and Pi cache retention. The gateway must enable session affinity for the model group; restarts, expiry and failover can still move a conversation. |
| Startup feels slow | It shouldn't: discovery is never awaited during startup and gives up after `timeoutMs` (default 8000 ms). |

## Development

```bash
npm install
npx tsc --noEmit      # types
npx vitest run        # unit tests (fixture-driven, no network)
npx biome check .     # format + lint
pi -e ./ --list-models
pi -e ./ -p "reply with OK" --model isisllm/qwen3-coder-next
```

See [AGENTS.md](AGENTS.md) for the architecture map and invariants, and
[CHANGELOG.md](CHANGELOG.md) for releases.

## How it works

```
index.ts      factory: build the provider, register it, refresh once per session, /isisllm
auth.ts       env-first key resolution, masked /login prompt
discovery.ts  GET {baseUrl}/models, error classification, no secrets in messages
metadata.ts   pure defaults → live limits → preset metadata → local overrides, clamping, heuristics
presets.json  metadata + defaults + exclude/reasoning/thinkingFormat patterns
config.ts     env + settings file + presets merging
```

Caching is deliberately pi's job: `createProvider({ fetchModels })` restores and persists the
catalog (`~/.pi/agent/models-store.json`). This extension keeps only an in-memory record of the
last attempt for `/isisllm status`.

## License

AGPL-3.0-or-later — see [LICENSE](LICENSE).

```
pi-isisllm — ISIS LLM gateway provider for pi
Copyright (C) 2026 Samuel Jones

This program is free software: you can redistribute it and/or modify it under the
terms of the GNU Affero General Public License as published by the Free Software
Foundation, either version 3 of the License, or (at your option) any later version.

This program is distributed in the hope that it will be useful, but WITHOUT ANY
WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A
PARTICULAR PURPOSE. See the GNU Affero General Public License for more details.
```

pi itself is MIT and is consumed as an optional peer dependency, so it stays unaffected by this
licence: nothing of pi's source is redistributed here.
