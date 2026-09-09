function bytesFrom(input: Uint8Array | ArrayBuffer | string) {
  if (typeof input === 'string') return new TextEncoder().encode(input)
  return input instanceof Uint8Array ? input : new Uint8Array(input)
}

export async function sha256Bytes(input: Uint8Array | ArrayBuffer | string) {
  const bytes = bytesFrom(input)
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  return new Uint8Array(await crypto.subtle.digest('SHA-256', buffer))
}

export function hexFromBytes(bytes: Uint8Array) {
  return [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('')
}

export async function sha256Hex(input: Uint8Array | ArrayBuffer | string) {
  return hexFromBytes(await sha256Bytes(input))
}

export async function deterministicUuid(seed: string) {
  const digest = await sha256Bytes(seed)
  const bytes = digest.slice(0, 16)
  bytes[6] = bytes[6] & 0x0f | 0x50
  bytes[8] = bytes[8] & 0x3f | 0x80
  const hex = hexFromBytes(bytes)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}
