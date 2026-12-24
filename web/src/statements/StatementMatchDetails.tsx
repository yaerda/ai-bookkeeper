import { useState } from 'react'
import { MASKED_AMOUNT } from '../presentationMode'
import { transactionRecordedByLabel } from '../transactionRecordedBy'
import type { TransactionType } from '../types'
import { formatChinaTimestamp } from './chinaTime'
import type { StatementReviewRow } from './types'

const currency = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' })
type ComparisonRow = Pick<StatementReviewRow,
  'provider' | 'rowNumber' | 'type' | 'amountInput' | 'merchantName' | 'sourceCategory' |
  'description' | 'paymentMethod' | 'status' | 'note' | 'existingMatches'>

function typeLabel(type: TransactionType | null) {
  return type === 'INCOME' ? '收入' : type === 'EXPENSE' ? '支出' : '收支待判断'
}

export function StatementMatchDetails({ row, dateLabel, categoryName, canViewIncome, onRequestSensitive, getErrorMessage }: {
  row: ComparisonRow
  dateLabel: string
  categoryName: string | null
  canViewIncome: boolean
  onRequestSensitive: () => Promise<void>
  getErrorMessage: (reason: unknown) => string
}) {
  const [unlocking, setUnlocking] = useState(false)
  const [unlockError, setUnlockError] = useState('')
  const hiddenIncomeCount = canViewIncome ? 0 : row.existingMatches.filter((item) => item.transaction.type === 'INCOME').length

  const unlock = async () => {
    if (unlocking) return
    setUnlockError('')
    setUnlocking(true)
    try {
      await onRequestSensitive()
    } catch (reason) {
      setUnlockError(getErrorMessage(reason))
    } finally {
      setUnlocking(false)
    }
  }

  return <div className="statement-comparison-layout">
    <section className="statement-comparison-card statement-comparison-source" aria-label="本次账单">
      <div className="statement-comparison-card-heading"><h4>本次账单</h4><span className="statement-muted">{row.provider === 'ALIPAY' ? '支付宝' : '微信'} · 第 {row.rowNumber} 行</span></div>
      <div className="statement-comparison-total"><span>{typeLabel(row.type)}</span><strong>{row.amountInput || '未填写金额'}</strong></div>
      <dl className="statement-comparison-fields">
        <dt>交易时间</dt><dd>{dateLabel}</dd>
        <dt>商户</dt><dd>{row.merchantName || '未提供'}</dd>
        <dt>来源分类</dt><dd>{row.sourceCategory}</dd>
        <dt>账本分类</dt><dd>{categoryName || '未选择'}</dd>
        <dt>来源状态</dt><dd>{row.status || '未提供'}</dd>
        <dt>收／付款</dt><dd>{row.paymentMethod || '未提供'}</dd>
        <dt>商品说明</dt><dd>{row.description || '无商品说明'}</dd>
      </dl>
      <div className="statement-comparison-note"><strong>当前备注</strong><p>{row.note || '无备注'}</p></div>
    </section>
    <section className="statement-comparison-results" aria-label="已有记录">
      <div className="statement-comparison-results-heading"><h4>已有记录（{row.existingMatches.length}）</h4><p className="statement-muted">稳定编号一致的记录不能重复导入；疑似重复仅供核对，不会自动合并或冲销旧账。</p></div>
      {hiddenIncomeCount > 0 && <div className="statement-income-lock">
        <p>{hiddenIncomeCount} 条历史收入详情仍受保护，验证后才会显示金额、商户和备注等信息。</p>
        <button className="secondary" disabled={unlocking} onClick={() => void unlock()}>{unlocking ? '正在验证…' : '验证后查看收入明细'}</button>
      </div>}
      {unlockError && <p className="field-error" role="alert">{unlockError}</p>}
      {!row.existingMatches.length && <p className="statement-muted">未找到可展示的历史候选，已有账目不会因此被修改。</p>}
      {row.existingMatches.map((item) => {
        const transaction = item.transaction
        const hidden = transaction.type === 'INCOME' && !canViewIncome
        const recordedBy = hidden ? null : transactionRecordedByLabel(transaction)
        return <article className="statement-comparison-card" key={transaction.syncId}>
          <div className="statement-comparison-card-heading">
            <span className={`statement-comparison-kind ${item.kind === 'EXACT_SYNC' ? 'exact' : 'candidate'}`}>{item.kind === 'EXACT_SYNC' ? '稳定编号一致' : '疑似重复'}</span>
            <strong className={`statement-comparison-amount ${transaction.type.toLowerCase()}`}>{hidden ? MASKED_AMOUNT : currency.format(transaction.amount)}</strong>
          </div>
          {hidden ? <p className="statement-muted">历史收入详情已隐藏。</p> : <>
            <dl className="statement-comparison-fields">
              <dt>收支</dt><dd>{typeLabel(transaction.type)}</dd>
              <dt>交易时间</dt><dd>{formatChinaTimestamp(transaction.date)}</dd>
              <dt>商户</dt><dd>{transaction.merchantName || '无商户'}</dd>
              <dt>账本分类</dt><dd>{transaction.categoryName || '未分类'}</dd>
              {recordedBy && <><dt>录入人</dt><dd>{recordedBy}</dd></>}
            </dl>
            <div className="statement-comparison-note"><strong>已保存备注</strong><p>{transaction.note || '无备注'}</p></div>
          </>}
        </article>
      })}
    </section>
  </div>
}
