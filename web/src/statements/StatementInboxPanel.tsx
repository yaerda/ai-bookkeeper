import { useCallback, useEffect, useState } from 'react'
import {
  deleteBillInboxItem,
  extractBillInboxItem,
  fetchBillInbox,
  type BillInboxItem,
} from './inboxApi'

interface StatementInboxPanelProps {
  disabled: boolean
  onImportFile: (file: File) => void | Promise<void>
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function formatReceivedAt(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

const sourceLabel: Record<BillInboxItem['sourceHint'], string> = {
  alipay: '支付宝',
  wechat: '微信',
  unknown: '账单',
}

export function StatementInboxPanel({ disabled, onImportFile }: StatementInboxPanelProps) {
  const [address, setAddress] = useState<string | null>(null)
  const [items, setItems] = useState<BillInboxItem[]>([])
  const [loading, setLoading] = useState(false)
  const [copied, setCopied] = useState(false)
  const [passwords, setPasswords] = useState<Record<string, string>>({})
  const [busyId, setBusyId] = useState<string | null>(null)
  const [itemErrors, setItemErrors] = useState<Record<string, string>>({})

  const loadInbox = useCallback(async (signal?: AbortSignal) => {
    setLoading(true)
    const result = await fetchBillInbox(signal)
    if (signal?.aborted) return
    setLoading(false)
    if (!result) return
    setAddress(result.address)
    setItems(result.items)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void fetchBillInbox(controller.signal).then((result) => {
      if (controller.signal.aborted || !result) return
      setAddress(result.address)
      setItems(result.items)
    })
    return () => controller.abort()
  }, [])

  if (!address) return null

  const copyAddress = async () => {
    try {
      await navigator.clipboard.writeText(address)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      setCopied(false)
    }
  }

  const handleExtract = async (item: BillInboxItem) => {
    const password = (passwords[item.id] ?? '').trim()
    if (item.encrypted && !password) {
      setItemErrors((current) => ({ ...current, [item.id]: '请先输入支付宝/微信发送的解压密码。' }))
      return
    }
    setBusyId(item.id)
    setItemErrors((current) => ({ ...current, [item.id]: '' }))
    try {
      const file = await extractBillInboxItem(item.id, password)
      setPasswords((current) => ({ ...current, [item.id]: '' }))
      if (item.encrypted) {
        setItems((current) => current.map((entry) => (
          entry.id === item.id
            ? { ...entry, filename: file.name, sizeBytes: file.size, encrypted: false, unlocked: true }
            : entry
        )))
      }
      await onImportFile(file)
    } catch (reason) {
      setItemErrors((current) => ({
        ...current,
        [item.id]: reason instanceof Error ? reason.message : '解压失败，请重试。',
      }))
    } finally {
      setBusyId(null)
    }
  }

  const handleDelete = async (item: BillInboxItem) => {
    setBusyId(item.id)
    setItemErrors((current) => ({ ...current, [item.id]: '' }))
    try {
      await deleteBillInboxItem(item.id)
      setItems((current) => current.filter((entry) => entry.id !== item.id))
    } catch (reason) {
      setItemErrors((current) => ({
        ...current,
        [item.id]: reason instanceof Error ? reason.message : '删除失败。',
      }))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <section className="statement-inbox-panel" aria-label="邮件账单收件箱">
      <div className="statement-inbox-header">
        <div className="statement-inbox-title">
          <strong>邮件账单收件箱</strong>
          <code className="statement-inbox-address">{address}</code>
        </div>
        <div className="statement-actions">
          <button type="button" className="small-button" onClick={() => void copyAddress()}>
            {copied ? '已复制邮箱' : '复制邮箱'}
          </button>
          <button type="button" className="small-button" disabled={loading || Boolean(busyId)} onClick={() => void loadInbox()}>
            {loading ? '刷新中…' : '刷新收件箱'}
          </button>
        </div>
      </div>
      {items.length === 0 ? (
        <p className="statement-muted statement-inbox-empty">
          在支付宝 / 微信导出账单时将接收邮箱填为上方地址，邮件到达后可直接在此输入 6 位解压密码并一键导入（密码仅用于内存解压，不落盘）。
        </p>
      ) : (
        <ul className="statement-inbox-list">
          {items.map((item) => {
            const busy = busyId === item.id
            return (
              <li key={item.id} className="statement-inbox-item">
                <div className="statement-inbox-meta">
                  <span className={`statement-provider-tag ${item.sourceHint}`}>{sourceLabel[item.sourceHint]}</span>
                  <strong className="statement-inbox-filename" title={item.filename}>{item.filename}</strong>
                  <span className="statement-muted">
                    {formatReceivedAt(item.receivedAt)} · {formatSize(item.sizeBytes)}
                    {item.encrypted ? ' · 加密压缩包' : item.unlocked ? ' · 已解锁' : ''}
                  </span>
                </div>
                <div className="statement-inbox-controls">
                  {item.encrypted && (
                    <input
                      type="password"
                      className="statement-inbox-password"
                      aria-label={`${item.filename} 解压密码`}
                      placeholder="输入 6 位解压密码"
                      value={passwords[item.id] ?? ''}
                      disabled={disabled || Boolean(busyId)}
                      onChange={(event) => setPasswords((current) => ({ ...current, [item.id]: event.target.value }))}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          void handleExtract(item)
                        }
                      }}
                    />
                  )}
                  <button
                    type="button"
                    className="secondary"
                    disabled={disabled || Boolean(busyId)}
                    onClick={() => void handleExtract(item)}
                  >
                    {busy ? '解压中…' : item.encrypted ? '解压并导入' : '直接导入'}
                  </button>
                  <button
                    type="button"
                    className="small-button"
                    disabled={disabled || Boolean(busyId)}
                    onClick={() => void handleDelete(item)}
                  >
                    删除
                  </button>
                </div>
                {itemErrors[item.id] && (
                  <p className="field-error statement-inbox-error" role="alert">{itemErrors[item.id]}</p>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
