import { useEffect, useState } from 'react'
import type { AiUploadProgress, PhotoOperationPhase } from './types'

function WaitingTime() {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const started = performance.now()
    const timer = window.setInterval(() => setSeconds(Math.floor((performance.now() - started) / 1000)), 1000)
    return () => window.clearInterval(timer)
  }, [])
  return <span className="ai-wait-time" role="timer" aria-live="off">已等待 {seconds} 秒</span>
}

function transferSize(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(2)} MB` : `${Math.ceil(bytes / 1024)} KB`
}

export function AiOcrProgress({ phase, upload, hasImage, hasResult, error }: {
  phase: PhotoOperationPhase
  upload: AiUploadProgress | null
  hasImage: boolean
  hasResult: boolean
  error: boolean
}) {
  if (phase === 'idle' && !hasImage && !hasResult && !error) return null
  const recognizing = phase === 'recognizing'
  const waiting = recognizing && upload?.phase === 'waiting'
  const uploading = recognizing && upload?.phase === 'uploading'
  const complete = phase === 'complete' || (phase === 'refreshing' && !hasImage)
  const step = complete ? 4 : phase === 'preparing' ? 0 : waiting ? 2
    : phase === 'saving' || phase === 'refreshing' || hasResult && !recognizing ? 3 : 1
  const percent = uploading && upload.total !== null
    ? Math.min(100, Math.max(0, Math.floor(upload.loaded / upload.total * 100))) : undefined
  const label = error ? '本次操作未完成，请查看提示'
    : phase === 'preparing' ? '正在处理图片：压缩并移除元数据'
    : phase === 'saving' ? '正在保存勾选项目'
    : phase === 'refreshing' ? '已保存记录，正在刷新账本'
    : phase === 'complete' ? '保存完成，本次图片及草稿已清空'
    : waiting ? '图片已上传，等待 AI 识别结果'
    : uploading ? '正在上传图片'
    : recognizing ? '正在确认登录状态，准备上传'
    : hasResult ? '识别完成，请核对后保存'
    : '图片已就绪，点击开始 AI 识别'
  return <section className={`ai-progress-panel${error ? ' has-error' : ''}`} aria-label="图片记账处理进度">
    <ol className="ai-progress-steps">{['处理图片', '上传图片', 'AI 识别', '核对保存'].map((name, index) =>
      <li key={name} className={index < step ? 'done' : index === step ? 'current' : ''} aria-current={index === step ? 'step' : undefined}>
        <span aria-hidden="true">{index < step ? '✓' : index + 1}</span>{name}
      </li>)}</ol>
    <div className="ai-progress-heading"><strong role="status">{label}</strong>{waiting && <WaitingTime />}</div>
    {uploading && <>
      <progress aria-label="图片上传进度" max={100} value={percent} />
      <p className="ai-transfer-detail">{percent === undefined ? '正在传输' : `${percent}%`} · 已发送 {transferSize(upload.loaded)}{upload.total === null ? '' : ` / ${transferSize(upload.total)}`}</p>
    </>}
    {(waiting || phase === 'preparing' || recognizing && !uploading && !waiting || phase === 'saving' || phase === 'refreshing') &&
      <progress aria-label={label} />}
    {waiting && <p className="ai-transfer-detail">上传已完成，识别尚未完成；请勿重复点击。取消等待不保证撤回服务器请求。</p>}
  </section>
}
