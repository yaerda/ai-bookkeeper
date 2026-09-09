import type { HttpRequest } from "@azure/functions";
import { z } from "zod";
import { readAiBytes, withAiDeadline } from "./aiStreams.js";

export class HttpRequestError extends Error {
  constructor(
    public readonly status: 400 | 413,
    public readonly code: "invalid_request" | "request_too_large",
    message: string
  ) {
    super(message);
  }
}

const jsonContentTypePattern = /^application\/json(?:\s*;\s*charset=utf-8)?$/i;

export function readQuery<T>(
  request: HttpRequest,
  schema: z.ZodType<T>
): T {
  const input: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [key, value] of request.query) {
    if (Object.hasOwn(input, key)) {
      throw new HttpRequestError(400, "invalid_request", "Query parameters must not be repeated.");
    }
    input[key] = value;
  }
  return schema.parse(input);
}

export async function readJsonBody(
  request: HttpRequest,
  options: {
    maximumBytes: number;
    timeoutMs: number;
  }
): Promise<unknown> {
  const contentType = request.headers.get("content-type") ?? "";
  const encoding = request.headers.get("content-encoding");
  if (!jsonContentTypePattern.test(contentType) ||
      (encoding !== null && encoding !== "identity")) {
    throw new HttpRequestError(400, "invalid_request", "Requests must use application/json.");
  }
  const length = request.headers.get("content-length");
  if (length !== null) {
    if (!/^\d+$/.test(length)) {
      throw new HttpRequestError(400, "invalid_request", "Content-Length is invalid.");
    }
    if (Number(length) > options.maximumBytes) {
      void request.body?.cancel().catch(() => undefined);
      throw new HttpRequestError(413, "request_too_large", "The request body exceeds the allowed size.");
    }
  }

  try {
    const bytes = await withAiDeadline(options.timeoutMs, (signal) =>
      readAiBytes(
        request.body,
        options.maximumBytes,
        signal,
        () => new HttpRequestError(413, "request_too_large", "The request body exceeds the allowed size.")
      )
    );
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (error) {
    if (error instanceof HttpRequestError) {
      throw error;
    }
    if (error instanceof z.ZodError || error instanceof SyntaxError || error instanceof TypeError) {
      throw new HttpRequestError(400, "invalid_request", "The request body is invalid JSON.");
    }
    throw new HttpRequestError(400, "invalid_request", "The request body could not be read safely.");
  }
}
