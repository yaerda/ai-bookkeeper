import type { AiLimits } from "./aiConfig.js";
import { AiError, invalidAiImage, invalidAiRequest } from "./aiErrors.js";

export type AiImageMime = "image/jpeg" | "image/png" | "image/webp";
export interface AiImage {
  mimeType: AiImageMime;
  data: string;
}
export interface ValidatedAiImage extends AiImage {
  width: number;
  height: number;
}

function requireImage(condition: unknown): asserts condition {
  if (!condition) throw invalidAiImage();
}

function dimensions(width: number, height: number, maxPixels: number) {
  requireImage(width > 0 && height > 0);
  if (width * height > maxPixels) {
    throw new AiError(413, "image_too_large", "Reduce the image dimensions before extracting.");
  }
  return { width, height };
}

const crcTable = Array.from({ length: 256 }, (_, index) => {
  let crc = index;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  return crc >>> 0;
});

function pngSize(bytes: Buffer, maxPixels: number) {
  requireImage(bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])));
  let size: ReturnType<typeof dimensions> | undefined;
  let imageData = false;
  let palette = false;
  let paletteRequired = false;
  let afterData = false;
  for (let offset = 8; offset < bytes.length;) {
    requireImage(offset + 12 <= bytes.length);
    const length = bytes.readUInt32BE(offset);
    const end = offset + 12 + length;
    requireImage(end <= bytes.length);
    const type = bytes.toString("latin1", offset + 4, offset + 8);
    requireImage(/^[A-Za-z]{4}$/.test(type));
    let crc = 0xffffffff;
    for (let index = offset + 4; index < end - 4; index++) {
      crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[index]) & 255];
    }
    requireImage(((crc ^ 0xffffffff) >>> 0) === bytes.readUInt32BE(end - 4));
    requireImage(!["acTL", "fcTL", "fdAT"].includes(type));
    if (type === "IHDR") {
      requireImage(offset === 8 && !size && length === 13);
      size = dimensions(bytes.readUInt32BE(offset + 8), bytes.readUInt32BE(offset + 12), maxPixels);
      const depth = bytes[offset + 16];
      const color = bytes[offset + 17];
      const depths: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
      requireImage(depths[color]?.includes(depth));
      requireImage(bytes[offset + 18] === 0 && bytes[offset + 19] === 0 && bytes[offset + 20] <= 1);
      paletteRequired = color === 3;
    } else {
      requireImage(size);
      if (type === "PLTE") {
        requireImage(!palette && !imageData && length > 0 && length <= 768 && length % 3 === 0);
        palette = true;
      } else if (type === "IDAT") {
        requireImage(!afterData && (!paletteRequired || palette));
        imageData ||= length > 0;
      } else if (type === "IEND") {
        requireImage(length === 0 && imageData && end === bytes.length);
        return size;
      } else {
        requireImage(type[0] === type[0].toLowerCase());
        if (imageData) afterData = true;
      }
    }
    offset = end;
  }
  throw invalidAiImage();
}

function jpegSize(bytes: Buffer, maxPixels: number) {
  requireImage(bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8);
  let offset = 2;
  let size: ReturnType<typeof dimensions> | undefined;
  let scanned = false;
  while (offset < bytes.length) {
    requireImage(bytes[offset++] === 0xff);
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xd9) {
      requireImage(size && scanned && offset === bytes.length);
      return size;
    }
    requireImage(marker !== undefined && marker !== 0 && marker !== 0xd8 && marker !== 0x01 &&
      !(marker >= 0xd0 && marker <= 0xd7) && offset + 2 <= bytes.length);
    const length = bytes.readUInt16BE(offset);
    requireImage(length >= 2 && offset + length <= bytes.length);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      requireImage(!size && [0xc0, 0xc2].includes(marker) && length >= 11 && bytes[offset + 2] === 8);
      size = dimensions(bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3), maxPixels);
      const components = bytes[offset + 7];
      requireImage([1, 3, 4].includes(components) && length === 8 + 3 * components);
    }
    requireImage(marker !== 0xdc);
    if (marker === 0xe2) requireImage(bytes.toString("latin1", offset + 2, offset + 6) !== "MPF\0");
    if (marker === 0xda) {
      requireImage(size && length >= 6 && length === 6 + 2 * bytes[offset + 2]);
      scanned = true;
      offset += length;
      const start = offset;
      while (offset < bytes.length) {
        if (bytes[offset] !== 0xff) { offset++; continue; }
        const next = bytes[offset + 1];
        if (next === 0 || (next >= 0xd0 && next <= 0xd7)) { offset += 2; continue; }
        break;
      }
      requireImage(offset > start);
    } else {
      offset += length;
    }
  }
  throw invalidAiImage();
}

function webpSize(bytes: Buffer, maxPixels: number) {
  requireImage(bytes.length >= 20 && bytes.toString("latin1", 0, 4) === "RIFF" &&
    bytes.toString("latin1", 8, 12) === "WEBP" && bytes.readUInt32LE(4) + 8 === bytes.length);
  let canvas: ReturnType<typeof dimensions> | undefined;
  let raster: ReturnType<typeof dimensions> | undefined;
  for (let offset = 12; offset < bytes.length;) {
    requireImage(offset + 8 <= bytes.length);
    const type = bytes.toString("latin1", offset, offset + 4);
    const length = bytes.readUInt32LE(offset + 4);
    const data = offset + 8;
    const end = data + length + (length % 2);
    requireImage(end <= bytes.length && !["ANIM", "ANMF"].includes(type));
    if (type === "VP8X") {
      requireImage(offset === 12 && length === 10 && (bytes[data] & 0xc3) === 0 &&
        bytes[data + 1] === 0 && bytes[data + 2] === 0 && bytes[data + 3] === 0);
      canvas = dimensions(bytes.readUIntLE(data + 4, 3) + 1, bytes.readUIntLE(data + 7, 3) + 1, maxPixels);
    } else if (type === "VP8 ") {
      requireImage(!raster && length > 10 && (bytes[data] & 1) === 0 &&
        bytes[data + 3] === 0x9d && bytes[data + 4] === 1 && bytes[data + 5] === 0x2a);
      raster = dimensions(bytes.readUInt16LE(data + 6) & 0x3fff, bytes.readUInt16LE(data + 8) & 0x3fff, maxPixels);
    } else if (type === "VP8L") {
      requireImage(!raster && length > 5 && bytes[data] === 0x2f);
      const header = bytes.readUInt32LE(data + 1);
      requireImage((header >>> 29) === 0);
      raster = dimensions((header & 0x3fff) + 1, ((header >>> 14) & 0x3fff) + 1, maxPixels);
    } else {
      requireImage(canvas && ["ALPH", "ICCP", "EXIF", "XMP "].includes(type));
    }
    offset = end;
  }
  requireImage(raster && (!canvas || (canvas.width === raster.width && canvas.height === raster.height)));
  return raster;
}

export function validateAiImage(image: AiImage, limits: AiLimits): ValidatedAiImage {
  const { data, mimeType } = image;
  if (data.length === 0 || data.length % 4 !== 0) throw invalidAiRequest();
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  if (data.length / 4 * 3 - padding > limits.maxImageBytes) {
    throw new AiError(413, "image_too_large", "Reduce the image file size before extracting.");
  }
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw invalidAiRequest();
  const bytes = Buffer.from(data, "base64");
  if (bytes.toString("base64") !== data) throw invalidAiRequest();
  const size = mimeType === "image/png" ? pngSize(bytes, limits.maxPixels)
    : mimeType === "image/jpeg" ? jpegSize(bytes, limits.maxPixels)
    : mimeType === "image/webp" ? webpSize(bytes, limits.maxPixels)
    : (() => { throw invalidAiImage(); })();
  return { mimeType, data, ...size };
}
