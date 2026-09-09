import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { deflateSync } from "node:zlib";
import type { TransactionAction } from "@azure/data-tables";
import { getAiConfig } from "../src/shared/aiConfig.js";
import type { AiModelOutput } from "../src/shared/aiModels.js";
import type { AiQuotaEntity, AiQuotaStore } from "../src/shared/aiQuota.js";

export const aiAccountId = "11111111-1111-4111-8111-111111111111";
export const aiLedgerId = "55555555-5555-4555-8555-555555555555";
export const aiRequestId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

export function aiEnvironment(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    AI_ENABLED: "true",
    AI_OPENAI_ENDPOINT: "https://test-openai.openai.azure.com",
    AI_OPENAI_DEPLOYMENT: "ChatGPT",
    AI_QUOTA_TABLE_ENDPOINT: "https://testaistore.table.core.windows.net",
    ...overrides
  };
}
export function testAiConfig(overrides: NodeJS.ProcessEnv = {}) {
  return getAiConfig(aiEnvironment(overrides));
}

export function pngChunk(type: string, data: Buffer): Buffer {
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, "ascii");
  data.copy(chunk, 8);
  let crc = 0xffffffff;
  for (const value of chunk.subarray(4, chunk.length - 4)) {
    crc ^= value;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  chunk.writeUInt32BE((crc ^ 0xffffffff) >>> 0, chunk.length - 4);
  return chunk;
}

export function pngImage(width = 1, height = 1, animation = false): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    ...(animation ? [pngChunk("acTL", Buffer.alloc(8))] : []),
    pngChunk("IDAT", deflateSync(Buffer.from([0, 100, 140, 190]))),
    pngChunk("IEND", Buffer.alloc(0))
  ]);
}

export function webpImage(width = 1, height = 1, animated = false): Buffer {
  const vp8x = Buffer.alloc(10);
  vp8x[0] = animated ? 2 : 0;
  vp8x.writeUIntLE(width - 1, 4, 3);
  vp8x.writeUIntLE(height - 1, 7, 3);
  const vp8 = Buffer.alloc(12);
  vp8[3] = 0x9d;
  vp8[4] = 1;
  vp8[5] = 0x2a;
  vp8.writeUInt16LE(width, 6);
  vp8.writeUInt16LE(height, 8);
  const chunk = (name: string, data: Buffer) => {
    const value = Buffer.alloc(8 + data.length + data.length % 2);
    value.write(name, 0, "ascii");
    value.writeUInt32LE(data.length, 4);
    data.copy(value, 8);
    return value;
  };
  const chunks = Buffer.concat([chunk("VP8X", vp8x), chunk("VP8 ", vp8)]);
  const header = Buffer.alloc(12);
  header.write("RIFF");
  header.writeUInt32LE(chunks.length + 4, 4);
  header.write("WEBP", 8);
  return Buffer.concat([header, chunks]);
}

export function jpegImage(width = 1, height = 1): Buffer {
  const frame = Buffer.from([0xff, 0xc0, 0, 11, 8, 0, 0, 0, 0, 1, 1, 0x11, 0]);
  frame.writeUInt16BE(height, 5);
  frame.writeUInt16BE(width, 7);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]), frame,
    Buffer.from([0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 0x3f, 0xff, 0xd9])
  ]);
}

export function extractionRequest(requestId = aiRequestId) {
  return {
    requestId, clientDate: "2026-09-07",
    image: { mimeType: "image/png" as const, data: pngImage().toString("base64") }
  };
}

export function modelItem(overrides: Partial<AiModelOutput["items"][number]> = {}): AiModelOutput["items"][number] {
  return {
    kind: "ITEM", amount: "12.50", type: "EXPENSE", categoryName: "餐饮",
    currency: "CNY", currencyConfidence: 0.99,
    merchantName: "Test cafe", note: "Lunch", date: "2026-09-07", confidence: 0.95, ...overrides
  };
}
export function modelOutput(items = [modelItem()]): AiModelOutput {
  return {
    complete: true,
    summary: { amount: "12.50", currency: "CNY", currencyConfidence: 0.99, type: "EXPENSE", confidence: 0.95 },
    items
  };
}

export function quotaConflict(statusCode: number): Error & { statusCode: number } {
  return Object.assign(new Error("Synthetic storage failure without production data"), { statusCode });
}

export class MemoryAiQuotaStore implements AiQuotaStore {
  readonly rows = new Map<string, AiQuotaEntity>();
  readonly batches: TransactionAction[][] = [];
  readonly reads: string[] = [];
  beforeCommit: ((actions: TransactionAction[]) => Promise<void> | void) | undefined;
  private revision = 0;

  async read(rowKey: string): Promise<AiQuotaEntity | undefined> {
    this.reads.push(rowKey);
    const entity = this.rows.get(rowKey);
    return entity ? structuredClone(entity) : undefined;
  }

  async commit(actions: TransactionAction[]): Promise<void> {
    this.batches.push(structuredClone(actions));
    await this.beforeCommit?.(actions);
    assert.equal(new Set(actions.map(([, entity]) => entity.partitionKey)).size, 1);
    assert.equal(new Set(actions.map(([, entity]) => entity.rowKey)).size, actions.length);
    for (const action of actions) {
      const [method, entity] = action;
      const existing = this.rows.get(entity.rowKey);
      if (method === "create" && existing) throw quotaConflict(409);
      if (method === "update" &&
          (!existing || action[2] !== "Replace" || action[3]?.etag !== existing.etag || action[3]?.etag === "*")) {
        throw quotaConflict(412);
      }
    }
    for (const [, entity] of actions) {
      this.rows.set(entity.rowKey, { ...structuredClone(entity), etag: `"v${++this.revision}"` } as AiQuotaEntity);
    }
  }
}

export function newAiRequestId() { return randomUUID(); }
