import { z } from "zod";
import { aiUuidSchema } from "./aiConfig.js";
import { AiError } from "./aiErrors.js";
import type { LedgerCategory } from "./categoryModels.js";

export const aiCategoryLimits = Object.freeze({
  maxRequestBytes: 64 * 1024,
  maxSources: 100,
  maxCatalog: 500,
  maxModelDataBytes: 64 * 1024,
  minimumConfidence: 0.8
});

export function invalidAiCategoryRequest(): AiError {
  return new AiError(400, "invalid_request", "Check the ledger, request ID and distinct source category names/types.");
}

export function invalidAiCategoryResult(): AiError {
  return new AiError(422, "category_matching_unreadable", "A complete, valid category match could not be obtained. Review categories manually or explicitly start a new attempt.");
}

export function aiCategoryUnavailable(): AiError {
  return new AiError(503, "ai_unavailable", "Category matching is temporarily unavailable. Please try again later.");
}

const sourceIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const categoryTypeSchema = z.enum(["INCOME", "EXPENSE"]);
const categoryNameSchema = z.string().min(1).max(100).regex(/^[^\u0000\uD800-\uDFFF]*$/u);
const sourceCategorySchema = z.object({
  sourceId: sourceIdSchema,
  name: categoryNameSchema.transform((value) => value.trim().replace(/\s+/gu, " "))
    .pipe(z.string().min(1).max(100)),
  type: categoryTypeSchema
}).strict();

const sourceCategoriesSchema = z.array(sourceCategorySchema).min(1).max(aiCategoryLimits.maxSources)
  .superRefine((categories, context) => {
    const ids = new Set<string>();
    const names = new Set<string>();
    for (const [index, category] of categories.entries()) {
      const key = JSON.stringify([category.type, category.name]);
      if (ids.has(category.sourceId) || names.has(key)) {
        context.addIssue({ code: "custom", message: "Duplicate source category", path: [index] });
      }
      ids.add(category.sourceId);
      names.add(key);
    }
  });

export const aiCategoryMatchRequestSchema = z.object({
  requestId: aiUuidSchema,
  sourceCategories: sourceCategoriesSchema
}).strict();
export type AiCategoryMatchRequest = z.infer<typeof aiCategoryMatchRequestSchema>;
export type AiSourceCategory = AiCategoryMatchRequest["sourceCategories"][number];

const catalogEntrySchema = z.object({
  id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  name: categoryNameSchema,
  type: categoryTypeSchema,
  isSystem: z.boolean()
}).strict();
export type AiCategoryCatalogEntry = z.infer<typeof catalogEntrySchema>;
export interface AiCategoryProviderInput {
  sourceCategories: ReadonlyArray<AiSourceCategory>;
  catalog: ReadonlyArray<AiCategoryCatalogEntry>;
}

export const aiCategoryModelOutputSchema = z.object({
  matches: z.array(z.object({
    sourceId: sourceIdSchema,
    categoryId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable(),
    confidence: z.number().finite().min(0).max(1)
  }).strict()).min(1).max(aiCategoryLimits.maxSources)
}).strict();
export type AiCategoryModelOutput = z.infer<typeof aiCategoryModelOutputSchema>;
export interface AiCategoryMatchResponse extends AiCategoryModelOutput {
  requestId: string;
  ledgerId: string;
  source: "AZURE_OPENAI";
  catalog: LedgerCategory[];
}

export const aiCategoryJsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    matches: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          sourceId: { type: "string" },
          categoryId: { type: ["integer", "null"] },
          confidence: { type: "number" }
        },
        required: ["sourceId", "categoryId", "confidence"]
      }
    }
  },
  required: ["matches"]
} as const;

export function prepareAiCategoryInput(
  sources: ReadonlyArray<AiSourceCategory>,
  catalog: ReadonlyArray<AiCategoryCatalogEntry>
): AiCategoryProviderInput {
  if (catalog.length > aiCategoryLimits.maxCatalog) {
    throw new AiError(503, "category_limit_exceeded", "The full ledger category catalog exceeds the 500-category matching limit.");
  }
  const input = {
    sourceCategories: sources.map(({ sourceId, name, type }) => ({ sourceId, name, type })),
    catalog: catalog.map(({ id, name, type, isSystem }) => ({ id, name, type, isSystem }))
  };
  const parsedSources = sourceCategoriesSchema.safeParse(input.sourceCategories);
  if (!parsedSources.success) throw invalidAiCategoryRequest();
  input.sourceCategories = parsedSources.data;
  if (!z.array(catalogEntrySchema).min(1).safeParse(input.catalog).success ||
      new Set(input.catalog.map(({ id }) => id)).size !== input.catalog.length) {
    throw aiCategoryUnavailable();
  }
  if (Buffer.byteLength(JSON.stringify(input), "utf8") > aiCategoryLimits.maxModelDataBytes) {
    throw new AiError(413, "category_payload_too_large", "The full catalog and source categories exceed the 64 KiB model-data limit.");
  }
  return input;
}

export function aiCategoryCatalogSignature(catalog: ReadonlyArray<AiCategoryCatalogEntry>): string {
  return JSON.stringify([...catalog].sort((a, b) => a.id - b.id)
    .map(({ id, name, type, isSystem }) => [id, name, type, isSystem]));
}

export function normalizeAiCategoryMatches(value: unknown, input: AiCategoryProviderInput): AiCategoryModelOutput {
  const parsed = aiCategoryModelOutputSchema.safeParse(value);
  if (!parsed.success || parsed.data.matches.length !== input.sourceCategories.length) throw invalidAiCategoryResult();
  const sources = new Map(input.sourceCategories.map((category) => [category.sourceId, category]));
  const catalog = new Map(input.catalog.map((category) => [category.id, category]));
  const matches = new Map<string, AiCategoryModelOutput["matches"][number]>();
  for (const match of parsed.data.matches) {
    const source = sources.get(match.sourceId);
    if (!source || matches.has(match.sourceId)) throw invalidAiCategoryResult();
    if (match.categoryId !== null) {
      const category = catalog.get(match.categoryId);
      if (!category || category.type !== source.type) throw invalidAiCategoryResult();
    }
    matches.set(match.sourceId, {
      sourceId: match.sourceId,
      categoryId: match.confidence < aiCategoryLimits.minimumConfidence ? null : match.categoryId,
      confidence: match.confidence
    });
  }
  return { matches: input.sourceCategories.map(({ sourceId }) => matches.get(sourceId)!) };
}
