import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AiOcrProgress } from './AiOcrProgress'

describe('honest image recognition progress', () => {
  it('shows actual upload fraction and transmitted bytes', () => {
    const html = renderToStaticMarkup(<AiOcrProgress phase="recognizing" upload={{ phase: 'uploading', loaded: 2560, total: 10240 }} hasImage hasResult={false} error={false} />)
    expect(html).toContain('value="25"')
    expect(html).toContain('25%')
    expect(html).toContain('10 KB')
    expect(html).toContain('正在上传图片')
  })

  it('does not invent percentages for unknown upload sizes or AI processing', () => {
    const uploading = renderToStaticMarkup(<AiOcrProgress phase="recognizing" upload={{ phase: 'uploading', loaded: 2048, total: null }} hasImage hasResult={false} error={false} />)
    expect(uploading).not.toContain('value=')
    expect(uploading).toContain('已发送 2 KB')
    const waiting = renderToStaticMarkup(<AiOcrProgress phase="recognizing" upload={{ phase: 'waiting' }} hasImage hasResult={false} error={false} />)
    expect(waiting).toContain('图片已上传，等待 AI 识别结果')
    expect(waiting).toContain('role="timer"')
    expect(waiting).not.toContain('value=')
  })

  it('separates saving, refreshing and a cleared completed project', () => {
    const render = (phase: 'saving' | 'refreshing' | 'complete') => renderToStaticMarkup(
      <AiOcrProgress phase={phase} upload={null} hasImage={phase === 'saving'} hasResult={phase === 'saving'} error={false} />,
    )
    expect(render('saving')).toContain('正在保存勾选项目')
    expect(render('refreshing')).toContain('正在刷新账本')
    expect(render('complete')).toContain('保存完成，本次图片及草稿已清空')
  })
})
