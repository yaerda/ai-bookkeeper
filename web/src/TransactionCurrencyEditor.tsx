import { useId } from 'react'
import { formatInventoryMoney } from './inventory/money'
import { transactionCurrencyLabels, transactionCurrencySymbols, TRANSACTION_CURRENCIES } from './transactionCurrency'
import type { useTransactionCurrency } from './useTransactionCurrency'

export function TransactionCurrencyEditor({ money, disabled }: { money: ReturnType<typeof useTransactionCurrency>; disabled: boolean }) {
  const amountId = useId()
  const rateId = useId()
  const label = transactionCurrencyLabels[money.currency]
  return <div className="transaction-money-editor">
    <div className="transaction-money-heading">
      <label htmlFor={amountId}>金额</label>
      <label>币种<select aria-label="币种" value={money.currency} disabled={disabled} onChange={(event) => {
        const next = TRANSACTION_CURRENCIES.find((value) => value === event.target.value)
        if (next) money.selectCurrency(next)
      }}>{TRANSACTION_CURRENCIES.map((currency) => <option key={currency} value={currency}>{transactionCurrencyLabels[currency]}</option>)}</select></label>
    </div>
    <div className="amount-field"><div>
      <b>{transactionCurrencySymbols[money.currency]}</b>
      <input id={amountId} autoFocus aria-label="金额" type="number" min="0.01" step="0.01"
        value={money.amount} disabled={disabled} onChange={(event) => money.setAmount(event.target.value)} />
    </div></div>
    {money.currency !== 'CNY' && <div className="transaction-fx-panel">
      <div className="transaction-fx-controls">
        <label htmlFor={rateId}>汇率（1 人民币 = 多少{label}）
          <input id={rateId} aria-label="记账汇率" inputMode="decimal" maxLength={21} value={money.rate}
            disabled={disabled} placeholder="可自动获取，也可手动填写" onChange={(event) => money.setRate(event.target.value)} />
        </label>
        <button type="button" className="small-button" disabled={disabled || money.loading} onClick={money.useReference}>按日期获取汇率</button>
      </div>
      {money.loading && <p className="muted" role="status">正在读取交易日期的参考汇率…</p>}
      {money.rateError && <p className="field-error" role="alert">参考汇率读取失败：{money.rateError}。可重试或手动填写，不会默认按 1:1 换算。</p>}
      {!money.loading && money.rate && <p className="muted">{money.mode === 'saved' ? '沿用已保存汇率' : money.mode === 'manual' ? '手动记账汇率' : '参考汇率'}{money.rateDate ? ` · ${money.rateDate}` : ''}</p>}
      <p className="transaction-fx-total">折合人民币 <strong>{money.value ? formatInventoryMoney(String(money.value.amount), 'CNY') : '—'}</strong></p>
      <p className="muted">原币金额和本笔汇率一起保存，之后不会随行情自动变化；收支、分类、趋势和项目统计统一使用折合人民币金额。</p>
      {money.mode === 'reference' && money.date > new Date().toISOString().slice(0, 10) &&
        <p className="muted">未来日期使用最新已公布汇率，不是预测值。</p>}
    </div>}
    {money.error && <p className="field-error" role="alert">{money.error}</p>}
  </div>
}
