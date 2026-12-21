// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Samuel Jones
/**
 * A self-contained System One (TypeSafe/Jev wire protocol) classifier client.
 *
 * Why this file exists instead of pi's canonical `typesafeSystemOneApi()`: Pi does not expose
 * the classifier API implementations to extensions — the virtual-module surface for extension
 * imports carries no `/api/*` subpaths and the extension view exports no classifier factory —
 * but `composeModelProvider()` uses whatever `classifiers` map an extension supplies, verbatim.
 * So the protocol is implemented here directly against the gateway, which serves the same
 * System One shape (NVIDIA's vLLM decision image behind LiteLLM).
 *
 * Deliberate simplifications versus the canonical client, all safe for this provider:
 *   * Text-only. A model whose `input` lacks `"image"` gets an error result when images are
 *     passed (canonical behaviour); the assets/data-URL image formats are not implemented, so
 *     a vision decision model would need them added here.
 *   * Single attempt. The canonical client retries provider errors; here a failed attempt
 *     returns an error `ClassifierResult` (never throws), and the calling extension's circuit
 *     breaker / defer-to-next-judge path is the retry policy.
 *   * Usage is reported unpriced (the decision models this provider serves are self-hosted and
 *     catalog-priced at zero), so `calculateCost` is not needed.
 *
 * Wire contract (mirrors pi-ai's `system-one-shared`): POST `{baseUrl}/systemone` with
 * `{ model, state, questions }`, public `bool` questions mapped to wire-level `noul`, bearer
 * auth from `options.apiKey`, honouring `options.signal` / `options.timeoutMs` / `options.fetch`.
 */

import type {
  ClassifierAnswer,
  ClassifierContext,
  ClassifierModel,
  ClassifierOptions,
  ClassifierQuestion,
  ClassifierResult,
  ProviderClassifier,
} from "@earendil-works/pi-ai";

const LABEL = "System One API";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredNumber(label: string, value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${label} returned an invalid ${field}`);
  }
  return value;
}

function probabilities(label: string, value: unknown, id: string): Record<string, number> {
  if (!isRecord(value)) {
    throw new Error(`${label} returned invalid probabilities for ${id}`);
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, probability]) => [
      key,
      requiredNumber(label, probability, `probability for ${id}.${key}`),
    ]),
  );
}

/** Maps public `bool` questions to the wire-level `noul` type. */
function wireQuestions(
  questions: Record<string, ClassifierQuestion>,
): Record<string, Record<string, unknown>> {
  return Object.fromEntries(
    Object.entries(questions).map(([id, question]) => [
      id,
      question.type === "bool"
        ? { ...question, type: "noul" }
        : ({ ...question } as Record<string, unknown>),
    ]),
  );
}

function parseAnswers(
  value: unknown,
  questions: Record<string, ClassifierQuestion>,
): Record<string, ClassifierAnswer> {
  if (!isRecord(value)) {
    throw new Error(`${LABEL} returned an unexpected response`);
  }
  const answers: Record<string, ClassifierAnswer> = {};
  for (const [id, question] of Object.entries(questions)) {
    const answer = value[id];
    if (!isRecord(answer)) {
      throw new Error(`${LABEL} did not return an answer for ${id}`);
    }
    if (question.type === "choice") {
      if (answer.type !== "choice" || typeof answer.choice !== "string") {
        throw new Error(`${LABEL} did not return a choice answer for ${id}`);
      }
      answers[id] = {
        type: "choice",
        choice: answer.choice,
        probabilities: probabilities(LABEL, answer.probabilities, id),
        confidence: requiredNumber(LABEL, answer.confidence, `confidence for ${id}`),
      };
    } else if (question.type === "score") {
      if (answer.type !== "score") {
        throw new Error(`${LABEL} did not return a score answer for ${id}`);
      }
      answers[id] = {
        type: "score",
        score: requiredNumber(LABEL, answer.score, `score for ${id}`),
        confidence: requiredNumber(LABEL, answer.confidence, `confidence for ${id}`),
      };
    } else {
      if (answer.type !== "noul") {
        throw new Error(`${LABEL} did not return a bool answer for ${id}`);
      }
      answers[id] = {
        type: "bool",
        probability: requiredNumber(LABEL, answer.noul, `probability for ${id}`),
      };
    }
  }
  return answers;
}

function parseUsage(value: unknown): ClassifierResult["usage"] {
  if (!isRecord(value)) return undefined;
  const count = (field: unknown): number =>
    typeof field === "number" && Number.isFinite(field) && field > 0 ? field : 0;
  if (value.input_tokens === undefined && value.output_tokens === undefined) return undefined;
  const input = count(value.input_tokens);
  const output = count(value.output_tokens);
  return {
    input,
    output,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: input + output,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

/** The classifier implementation for `api: "typesafe-system-one"` models. */
export function systemOneClassifierApi(): ProviderClassifier {
  return {
    classify: async (
      model: ClassifierModel<"typesafe-system-one">,
      context: ClassifierContext,
      options?: ClassifierOptions,
    ): Promise<ClassifierResult> => {
      const output: ClassifierResult = {
        api: "typesafe-system-one",
        provider: model.provider,
        model: model.id,
        answers: {},
        stopReason: "stop",
        timestamp: Date.now(),
      };
      try {
        if (context.images?.length) {
          throw new Error(`${LABEL} does not support image input for ${model.id}`);
        }
        const apiKey = options?.apiKey;
        if (!apiKey) {
          throw new Error(`No API key for provider: ${model.provider}`);
        }
        const url = new URL("systemone", `${model.baseUrl.replace(/\/+$/u, "")}/`);
        const payload = {
          model: model.id,
          state: context.state,
          questions: wireQuestions(context.questions),
        };
        const timeoutSignal =
          options?.timeoutMs !== undefined ? AbortSignal.timeout(options.timeoutMs) : undefined;
        const signal =
          options?.signal && timeoutSignal
            ? AbortSignal.any([options.signal, timeoutSignal])
            : (options.signal ?? timeoutSignal);
        const fetchFn = options?.fetch ?? globalThis.fetch;
        const response = await fetchFn(url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${apiKey}`,
            "content-type": "application/json",
            ...(options?.headers ?? {}),
          },
          body: JSON.stringify(payload),
          signal,
        });
        if (!response.ok) {
          throw new Error(`${LABEL} returned ${response.status}`);
        }
        const body: unknown = await response.json();
        if (!isRecord(body)) {
          throw new Error(`${LABEL} returned an unexpected response`);
        }
        // Set before parsing answers: a request with malformed answers was still billed.
        const usage = parseUsage(body.usage);
        if (usage) output.usage = usage;
        output.answers = parseAnswers(body.answers, context.questions);
        return output;
      } catch (error) {
        output.stopReason = options?.signal?.aborted ? "aborted" : "error";
        output.errorMessage = error instanceof Error ? error.message : String(error);
        return output;
      }
    },
  };
}
