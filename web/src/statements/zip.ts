import { Inflate } from 'fflate'

export interface ZipLimits {
  maxEntries: number
  maxCompressedBytes: number
  maxUncompressedBytes: number
  maxXmlBytes: number
}

interface ZipEntry {
  name: string
  method: number
  compressedSize: number
  uncompressedSize: number
  crc32: number
  flags: number
  localHeaderOffset: number
  extraLength: number
}

const EOCD = 0x06054b50
const CENTRAL = 0x02014b50
const LOCAL = 0x04034b50

const crcTable = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index++) {
    let value = index
    for (let round = 0; round < 8; round++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    table[index] = value >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array) {
  let value = 0xffffffff
  for (const byte of bytes) value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8)
  return (value ^ 0xffffffff) >>> 0
}

function readUint32(view: DataView, offset: number) {
  return view.getUint32(offset, true)
}

function readUint16(view: DataView, offset: number) {
  return view.getUint16(offset, true)
}

function decodeName(bytes: Uint8Array) {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}

function findEocd(bytes: Uint8Array) {
  const minimum = 22
  if (bytes.length < minimum) throw new Error('ZIP 结构无效')
  const start = Math.max(0, bytes.length - 0xffff - minimum)
  for (let offset = bytes.length - minimum; offset >= start; offset--) {
    if (bytes[offset] === 0x50 && bytes[offset + 1] === 0x4b && bytes[offset + 2] === 0x05 && bytes[offset + 3] === 0x06) return offset
  }
  throw new Error('未找到 ZIP 中央目录')
}

export function unzipEntries(bytes: Uint8Array, limits: ZipLimits) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const eocdOffset = findEocd(bytes)
  if (readUint32(view, eocdOffset) !== EOCD) throw new Error('ZIP 结束标记无效')
  const diskNumber = readUint16(view, eocdOffset + 4)
  const centralDisk = readUint16(view, eocdOffset + 6)
  const entryCount = readUint16(view, eocdOffset + 10)
  const centralSize = readUint32(view, eocdOffset + 12)
  const centralOffset = readUint32(view, eocdOffset + 16)
  const archiveCommentLength = readUint16(view, eocdOffset + 20)
  if (eocdOffset + 22 + archiveCommentLength !== bytes.length) throw new Error('ZIP 结束目录边界无效')
  if (diskNumber || centralDisk || readUint16(view, eocdOffset + 8) !== entryCount) {
    throw new Error('不支持分卷 ZIP 账单')
  }
  if (entryCount < 1 || entryCount > limits.maxEntries) throw new Error('ZIP 条目数量超出安全范围')
  if (centralOffset + centralSize > eocdOffset) throw new Error('ZIP 中央目录越界')
  const entries: ZipEntry[] = []
  const names = new Set<string>()
  let compressedTotal = 0
  let uncompressedTotal = 0
  let offset = centralOffset
  for (let index = 0; index < entryCount; index++) {
    if (offset + 46 > centralOffset + centralSize) throw new Error('ZIP 中央目录条目不完整')
    if (readUint32(view, offset) !== CENTRAL) throw new Error('ZIP 中央目录损坏')
    const flags = readUint16(view, offset + 8)
    const method = readUint16(view, offset + 10)
    const crc = readUint32(view, offset + 16)
    const compressedSize = readUint32(view, offset + 20)
    const uncompressedSize = readUint32(view, offset + 24)
    const nameLength = readUint16(view, offset + 28)
    const extraLength = readUint16(view, offset + 30)
    const commentLength = readUint16(view, offset + 32)
    const localHeaderOffset = readUint32(view, offset + 42)
    const nameStart = offset + 46
    const nameEnd = nameStart + nameLength
    if (nameEnd > bytes.length) throw new Error('ZIP 文件名越界')
    const name = decodeName(bytes.subarray(nameStart, nameEnd))
    if (!name || name.startsWith('/') || name.includes('\\') || name.includes('../')) throw new Error('ZIP 条目路径无效')
    if (offset + 46 + nameLength + extraLength + commentLength > centralOffset + centralSize) throw new Error('ZIP 中央目录条目越界')
    if (names.has(name)) throw new Error('ZIP 包含重复条目')
    names.add(name)
    compressedTotal += compressedSize
    uncompressedTotal += uncompressedSize
    entries.push({ name, method, compressedSize, uncompressedSize, crc32: crc, flags, localHeaderOffset, extraLength })
    offset = nameEnd + extraLength + commentLength
  }
  if (offset !== centralOffset + centralSize) throw new Error('ZIP 中央目录边界无效')
  if (compressedTotal > limits.maxCompressedBytes || uncompressedTotal > limits.maxUncompressedBytes) {
    throw new Error('ZIP 解压体积超出安全范围')
  }
  const result = new Map<string, Uint8Array>()
  for (const entry of entries) {
    if (entry.flags & 0x41) throw new Error('不支持加密 XLSX 账单')
    const headerOffset = entry.localHeaderOffset
    if (headerOffset + 30 > bytes.length || readUint32(view, headerOffset) !== LOCAL) throw new Error('ZIP 本地头无效')
    const localFlags = readUint16(view, headerOffset + 6)
    const localMethod = readUint16(view, headerOffset + 8)
    const nameLength = readUint16(view, headerOffset + 26)
    const extraLength = readUint16(view, headerOffset + 28)
    const localNameStart = headerOffset + 30
    const localNameEnd = localNameStart + nameLength
    if (localNameEnd > bytes.length) throw new Error('ZIP 本地文件名越界')
    const localName = decodeName(bytes.subarray(localNameStart, localNameEnd))
    if (localName !== entry.name || localFlags !== entry.flags || localMethod !== entry.method) throw new Error('ZIP 本地头与中央目录不一致')
    const dataStart = headerOffset + 30 + nameLength + extraLength
    const dataEnd = dataStart + entry.compressedSize
    if (dataStart > centralOffset || dataEnd > centralOffset) throw new Error('ZIP 数据越界')
    if (/\.xml$|\.rels$/i.test(entry.name) && entry.uncompressedSize > limits.maxXmlBytes) throw new Error('XLSX XML 体积超出安全范围')
    const compressed = bytes.subarray(dataStart, dataEnd)
    let uncompressed: Uint8Array
    if (entry.method === 0) {
      if (entry.uncompressedSize !== entry.compressedSize) throw new Error('ZIP 存储条目大小不一致')
      uncompressed = compressed.slice()
    } else if (entry.method === 8) {
      const chunks: Uint8Array[] = []
      let total = 0
      const stream = new Inflate((chunk, _final) => {
        total += chunk.length
        if (total > entry.uncompressedSize || total > limits.maxUncompressedBytes ||
          /\.xml$|\.rels$/i.test(entry.name) && total > limits.maxXmlBytes) throw new Error('ZIP 解压体积超出安全范围')
        chunks.push(chunk.slice())
      })
      if (!compressed.length) throw new Error('ZIP 压缩数据为空')
      // Limit each inflation step, rather than allocating a whole forged-size entry before checking.
      for (let start = 0; start < compressed.length; start += 256) {
        const end = Math.min(compressed.length, start + 256)
        stream.push(compressed.subarray(start, end), end === compressed.length)
      }
      uncompressed = new Uint8Array(total)
      let cursor = 0
      for (const chunk of chunks) {
        uncompressed.set(chunk, cursor)
        cursor += chunk.length
      }
    } else throw new Error('不支持的 ZIP 压缩方法')
    if (uncompressed.length !== entry.uncompressedSize) throw new Error('ZIP 解压大小不符')
    if (uncompressed.length > limits.maxXmlBytes && /\.xml$/i.test(entry.name)) throw new Error('XLSX XML 体积超出安全范围')
    if (crc32(uncompressed) !== entry.crc32) throw new Error('ZIP CRC 校验失败')
    result.set(entry.name, uncompressed)
  }
  return result
}
