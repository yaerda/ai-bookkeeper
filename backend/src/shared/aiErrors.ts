export class AiError extends Error {
  constructor(
    public readonly status: 400 | 401 | 403 | 409 | 412 | 413 | 422 | 423 | 429 | 503,
    public readonly code: string,
    message: string,
    public readonly retryAfterSeconds?: number
  ) {
    super(message);
  }
}

export function aiUnavailable(): AiError {
  return new AiError(503, "ai_unavailable", "Image extraction is temporarily unavailable. Please try again later.");
}

export function invalidAiRequest(): AiError {
  return new AiError(400, "invalid_request", "Check the selected ledger, request ID, date and image, then try again.");
}

export function invalidAiImage(): AiError {
  return new AiError(422, "invalid_image", "Use a complete, non-animated JPEG, PNG or WebP image.");
}

export function invalidAiResult(): AiError {
  return new AiError(422, "extraction_unreadable", "A complete, reliable draft could not be extracted. Review the image or explicitly start a new attempt.");
}
