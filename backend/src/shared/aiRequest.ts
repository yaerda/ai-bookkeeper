import type { HttpRequest } from "@azure/functions";
import { z } from "zod";
import { aiUuidSchema, type AiConfig } from "./aiConfig.js";
import { AiError, invalidAiRequest } from "./aiErrors.js";
import { aiExtractRequestSchema, type AiExtractRequest } from "./aiModels.js";
import { readAiBytes, withAiDeadline } from "./aiStreams.js";

export function aiLedgerQuery(request: HttpRequest): string {
  const entries = [...request.query];
  if (entries.length !== 1 || entries[0][0] !== "ledgerId") throw invalidAiRequest();
  const result = aiUuidSchema.safeParse(entries[0][1]);
  if (!result.success) throw invalidAiRequest();
  return result.data;
}

export async function readAiRequest(request: HttpRequest, config: AiConfig): Promise<AiExtractRequest> {
  const tooLarge = () => new AiError(413, "image_too_large", "Reduce the uploaded image file size before extracting.");
  const maximum = 4 * Math.ceil(config.limits.maxImageBytes / 3) + 1024;
  const contentType = request.headers.get("content-type") ?? "";
  const encoding = request.headers.get("content-encoding");
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(contentType) ||
      (encoding !== null && encoding !== "identity")) throw invalidAiRequest();
  const length = request.headers.get("content-length");
  if (length !== null) {
    if (!/^\d+$/.test(length)) throw invalidAiRequest();
    if (Number(length) > maximum) {
      void request.body?.cancel().catch(() => undefined);
      throw tooLarge();
    }
  }
  try {
    const bytes = await withAiDeadline(config.requestTimeoutMs, (signal) =>
      readAiBytes(request.body, maximum, signal, tooLarge)
    );
    const json: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return aiExtractRequestSchema.parse(json);
  } catch (error) {
    if (error instanceof AiError) throw error;
    if (error instanceof z.ZodError || error instanceof SyntaxError || error instanceof TypeError) {
      throw invalidAiRequest();
    }
    throw new AiError(400, "request_timeout", "The image upload did not complete in time. Please try again.");
  }
}
