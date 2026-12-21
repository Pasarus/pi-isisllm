// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Samuel Jones

import type { ClassifierContext, ClassifierModel } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { systemOneClassifierApi } from "../systemone.js";

const MODEL: ClassifierModel<"typesafe-system-one"> = {
  type: "classifier",
  id: "nemotron-3.5-decision-8b",
  name: "Nemotron 3.5 Decision 8B",
  api: "typesafe-system-one",
  provider: "isisllm",
  baseUrl: "https://gw.example.test/v1",
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 131072,
};

const CONTEXT: ClassifierContext = {
  state: { task: "run uname -a" },
  questions: {
    safe: {
      type: "bool",
      instructions: "Is the command safe?",
      criteria: { true: "Safe", false: "Unsafe" },
    },
    team: {
      type: "choice",
      instructions: "Which team?",
      criteria: { ops: "Operations", it: "IT" },
    },
    severity: {
      type: "score",
      instructions: "How severe?",
      criteria: ["low", "high"],
    },
  },
};

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const OK_BODY = {
  answers: {
    safe: { type: "noul", noul: 0.97 },
    team: {
      type: "choice",
      choice: "ops",
      probabilities: { ops: 0.9, it: 0.1 },
      confidence: 0.9,
    },
    severity: { type: "score", score: 1.2, confidence: 0.8 },
  },
  usage: { input_tokens: 120, output_tokens: 3 },
};

describe("systemOneClassifierApi", () => {
  it("posts to {baseUrl}/systemone with bearer auth and parses all three answer types", async () => {
    let seenUrl = "";
    let seenBody = "";
    let seenAuth = "";
    const api = systemOneClassifierApi();
    const result = await api.classify(MODEL, CONTEXT, {
      apiKey: "test-key",
      fetch: (async (url: URL | string | Request, init?: RequestInit) => {
        seenUrl = String(url);
        seenBody = String(init?.body);
        seenAuth = String((init?.headers as Record<string, string>)?.authorization);
        return response(OK_BODY);
      }) as typeof fetch,
    });
    expect(seenUrl).toBe("https://gw.example.test/v1/systemone");
    expect(seenAuth).toBe("Bearer test-key");
    // Public bool questions go on the wire as noul.
    expect(JSON.parse(seenBody).questions.safe.type).toBe("noul");
    expect(result.stopReason).toBe("stop");
    expect(result.answers.safe).toEqual({ type: "bool", probability: 0.97 });
    expect(result.answers.team).toMatchObject({ type: "choice", choice: "ops" });
    expect(result.answers.severity).toMatchObject({ type: "score", score: 1.2 });
    expect(result.usage?.totalTokens).toBe(123);
  });

  it("returns an error result (never throws) on an HTTP failure", async () => {
    const api = systemOneClassifierApi();
    const result = await api.classify(MODEL, CONTEXT, {
      apiKey: "test-key",
      fetch: (async () => response({ error: "boom" }, 500)) as typeof fetch,
    });
    expect(result.stopReason).toBe("error");
    expect(result.errorMessage).toContain("500");
    expect(result.answers).toEqual({});
  });

  it("returns an error result without an API key", async () => {
    const api = systemOneClassifierApi();
    const result = await api.classify(MODEL, CONTEXT, {
      fetch: (async () => response(OK_BODY)) as typeof fetch,
    });
    expect(result.stopReason).toBe("error");
    expect(result.errorMessage).toContain("No API key");
  });

  it("refuses image input on a text-only model", async () => {
    const api = systemOneClassifierApi();
    const result = await api.classify(
      MODEL,
      {
        ...CONTEXT,
        images: [{ type: "image", data: "x", mimeType: "image/png" }],
      },
      { apiKey: "test-key", fetch: (async () => response(OK_BODY)) as typeof fetch },
    );
    expect(result.stopReason).toBe("error");
    expect(result.errorMessage).toContain("image input");
  });

  it("returns an error result when an answer is missing", async () => {
    const api = systemOneClassifierApi();
    const result = await api.classify(MODEL, CONTEXT, {
      apiKey: "test-key",
      fetch: (async () =>
        response({ answers: { safe: { type: "noul", noul: 0.5 } } })) as typeof fetch,
    });
    expect(result.stopReason).toBe("error");
    expect(result.errorMessage).toContain("did not return an answer for team");
  });
});
