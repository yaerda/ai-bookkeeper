import { z } from "zod";
import type { AiConfig } from "./aiConfig.js";
import { getAiCredential } from "./aiCredential.js";
import { AiError } from "./aiErrors.js";
import { readAiBytes, withAiDeadline } from "./aiStreams.js";

export const aiTokenScope = "https://ai.azure.com/.default";

export interface AiCompletionDependencies {
  token: (scope: string, signal: AbortSignal) => Promise<string>;
  fetch: typeof globalThis.fetch;
}

interface AiCompletionRequest<T> {
  schemaName: string;
  schema: object;
  systemPrompt: string;
  userContent: string | ReadonlyArray<
    { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }
  >;
  parse: (value: unknown) => T;
  invalidResult: () => AiError;
  unavailable: () => AiError;
}

const completionSchema = z.object({
  prompt_filter_results: z.unknown().optional(),
  choices: z.array(z.object({
    finish_reason: z.literal("stop"),
    content_filter_results: z.unknown().optional(),
    message: z.object({
      role: z.literal("assistant").optional(),
      content: z.string().min(1),
      refusal: z.null().optional(),
      tool_calls: z.array(z.unknown()).max(0).optional(),
      function_call: z.never().optional()
    })
  })).length(1)
});

function wasFiltered(value: unknown, invalidResult: () => AiError): boolean {
  const pending = [value];
  let visited = 0;
  while (pending.length) {
    if (++visited > 512) throw invalidResult();
    const entry = pending.pop();
    if (entry && typeof entry === "object") {
      if ("filtered" in entry && entry.filtered === true) return true;
      pending.push(...Object.values(entry));
    }
  }
  return false;
}

export function createAiCompletion(dependencies: AiCompletionDependencies) {
  return async <T>(config: AiConfig, input: AiCompletionRequest<T>): Promise<T> => {
    if (!config.enabled || !config.configured) throw input.unavailable();
    try {
      return await withAiDeadline(config.modelTimeoutMs, async (signal) => {
        const token = await dependencies.token(aiTokenScope, signal);
        signal.throwIfAborted();
        if (!token) throw input.unavailable();
        const response = await dependencies.fetch(`${config.endpoint}/openai/v1/chat/completions`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" },
          signal,
          redirect: "error",
          body: JSON.stringify({
            model: config.deployment,
            store: false,
            temperature: 0.1,
            max_completion_tokens: config.outputTokens,
            response_format: { type: "json_schema", json_schema: { name: input.schemaName, strict: true, schema: input.schema } },
            messages: [
              { role: "system", content: input.systemPrompt },
              { role: "user", content: input.userContent }
            ]
          })
        });
        if (!response.ok || signal.aborted) {
          void response.body?.cancel().catch(() => undefined);
          throw input.unavailable();
        }
        const length = response.headers.get("content-length");
        if (length !== null && (!/^\d+$/.test(length) || Number(length) > config.maxResponseBytes)) {
          void response.body?.cancel().catch(() => undefined);
          throw input.invalidResult();
        }
        const bytes = await readAiBytes(response.body, config.maxResponseBytes, signal, input.invalidResult);
        try {
          const envelope = completionSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
          if (wasFiltered(envelope.prompt_filter_results, input.invalidResult) ||
              wasFiltered(envelope.choices[0].content_filter_results, input.invalidResult)) {
            throw input.invalidResult();
          }
          return input.parse(JSON.parse(envelope.choices[0].message.content));
        } catch {
          throw input.invalidResult();
        }
      });
    } catch (error) {
      if (error instanceof AiError) throw error;
      throw input.unavailable();
    }
  };
}

export function azureAiCompletionDependencies(config: AiConfig): AiCompletionDependencies {
  return {
    token: async (scope, signal) => {
      const token = await getAiCredential(config.credentialMode).getToken(scope, { abortSignal: signal });
      return token?.token ?? "";
    },
    fetch: globalThis.fetch
  };
}
