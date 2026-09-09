import type { HttpRequest } from "@azure/functions";
import type { AiCategoryMatchRequest, AiCategoryModelOutput, AiCategoryProviderInput } from "../src/shared/aiCategoryModels.js";
import type { LedgerCategory } from "../src/shared/categoryModels.js";
import { aiLedgerId, aiRequestId } from "./aiTestSupport.js";

export const syntheticCategoryCatalog: LedgerCategory[] = [
  { id: 11, name: "其他", type: "EXPENSE", icon: "tag", color: "#112233", sortOrder: 10, isSystem: true },
  { id: 12, name: "家用电器", type: "EXPENSE", icon: "home", color: "#223344", sortOrder: 100, isSystem: false },
  { id: 21, name: "其他", type: "INCOME", icon: "tag", color: "#334455", sortOrder: 10, isSystem: true },
  { id: 22, name: "稿费", type: "INCOME", icon: "edit", color: "#445566", sortOrder: 100, isSystem: false }
];

export function categoryMatchRequest(requestId = aiRequestId): AiCategoryMatchRequest {
  return {
    requestId,
    sourceCategories: [
      { sourceId: "expense_appliances", name: "家电", type: "EXPENSE" },
      { sourceId: "income_writing", name: "稿酬", type: "INCOME" }
    ]
  };
}

export function categoryProviderInput(): AiCategoryProviderInput {
  return { sourceCategories: categoryMatchRequest().sourceCategories, catalog: structuredClone(syntheticCategoryCatalog) };
}

export function categoryModelOutput(): AiCategoryModelOutput {
  return {
    matches: [
      { sourceId: "expense_appliances", categoryId: 12, confidence: 0.96 },
      { sourceId: "income_writing", categoryId: 22, confidence: 0.92 }
    ]
  };
}

export function categoryCompletion(output: unknown = categoryModelOutput()) {
  return { choices: [{ finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(output), refusal: null } }] };
}

export function categoryStreamRequest(
  chunks: Uint8Array[],
  headers: Record<string, string> = {},
  ledgerId = aiLedgerId,
  onRead?: () => Promise<void>
) {
  let cancelled = false;
  let reads = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (reads++ === 0) await onRead?.();
      const chunk = chunks.shift();
      if (chunk) controller.enqueue(chunk);
      else controller.close();
    },
    cancel() { cancelled = true; }
  }, { highWaterMark: 0 });
  const requestHeaders = new Headers({ "content-type": "application/json", Authorization: "Bearer alice" });
  for (const [name, value] of Object.entries(headers)) requestHeaders.set(name, value);
  return {
    request: {
      headers: requestHeaders,
      query: new URLSearchParams({ ledgerId }),
      body
    } as unknown as HttpRequest,
    body,
    cancelled: () => cancelled,
    reads: () => reads
  };
}
