import type { HttpRequest } from "@azure/functions";
import { z } from "zod";
import {
  aiCategoryLimits, aiCategoryMatchRequestSchema, invalidAiCategoryRequest, type AiCategoryMatchRequest
} from "./aiCategoryModels.js";
import type { AiConfig } from "./aiConfig.js";
import { AiError } from "./aiErrors.js";
import { readAiBytes, withAiDeadline } from "./aiStreams.js";

export async function readAiCategoryRequest(request: HttpRequest, config: AiConfig): Promise<AiCategoryMatchRequest> {
  const tooLarge = () => new AiError(413, "request_too_large", "The category matching request exceeds 64 KiB.");
  const cancel = () => { void request.body?.cancel().catch(() => undefined); };
  const contentType = request.headers.get("content-type") ?? "";
  const encoding = request.headers.get("content-encoding");
  if (!/^application\/json\s*(?:;\s*charset\s*=\s*(?:"utf-8"|utf-8)\s*)?$/i.test(contentType) ||
      (encoding !== null && !/^identity$/i.test(encoding)) || !request.body) {
    cancel();
    throw invalidAiCategoryRequest();
  }
  const length = request.headers.get("content-length");
  if (length !== null) {
    if (!/^\d+$/.test(length)) {
      cancel();
      throw invalidAiCategoryRequest();
    }
    if (Number(length) > aiCategoryLimits.maxRequestBytes) {
      cancel();
      throw tooLarge();
    }
  }
  try {
    const bytes = await withAiDeadline(config.requestTimeoutMs, (signal) =>
      readAiBytes(request.body, aiCategoryLimits.maxRequestBytes, signal, tooLarge)
    );
    if (length !== null && Number(length) !== bytes.byteLength) throw invalidAiCategoryRequest();
    const json: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return aiCategoryMatchRequestSchema.parse(json);
  } catch (error) {
    if (error instanceof AiError) throw error;
    if (error instanceof z.ZodError || error instanceof SyntaxError || error instanceof TypeError) {
      throw invalidAiCategoryRequest();
    }
    throw new AiError(400, "request_timeout", "The category upload did not complete in time. Please try again.");
  }
}
