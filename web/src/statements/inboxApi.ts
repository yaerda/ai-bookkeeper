export interface BillInboxItem {
  id: string
  filename: string
  subject: string
  sender: string
  receivedAt: string
  sizeBytes: number
  encrypted: boolean
  unlocked?: boolean
  sourceHint: 'alipay' | 'wechat' | 'unknown'
}

export interface BillInboxResponse {
  address: string
  items: BillInboxItem[]
}

function decodeBase64Bytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64)
  const buffer = new ArrayBuffer(binary.length)
  const bytes = new Uint8Array(buffer)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

export async function fetchBillInbox(signal?: AbortSignal): Promise<BillInboxResponse | null> {
  try {
    const response = await fetch('/_inbox/items', {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      signal,
    })
    if (!response.ok) return null
    const contentType = response.headers.get('content-type') ?? ''
    if (!contentType.includes('application/json')) return null
    const data = (await response.json()) as Partial<BillInboxResponse>
    if (typeof data.address !== 'string' || !Array.isArray(data.items)) return null
    return { address: data.address, items: data.items }
  } catch {
    return null
  }
}

export async function extractBillInboxItem(id: string, password: string): Promise<File> {
  const response = await fetch(`/_inbox/items/${encodeURIComponent(id)}/extract`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ password }),
  })
  const data = (await response.json().catch(() => ({}))) as {
    filename?: string
    mimeType?: string
    contentBase64?: string
    message?: string
  }
  if (!response.ok) {
    throw new Error(data.message || '账单解压失败，请核对解压密码后重试。')
  }
  if (!data.filename || !data.contentBase64) {
    throw new Error('服务器未返回有效的账单文件。')
  }
  const bytes = decodeBase64Bytes(data.contentBase64)
  return new File([bytes], data.filename, {
    type: data.mimeType || 'application/octet-stream',
  })
}

export async function deleteBillInboxItem(id: string): Promise<void> {
  const response = await fetch(`/_inbox/items/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  })
  if (!response.ok) {
    throw new Error('删除邮件账单失败，请稍后重试。')
  }
}
