import { presentationValue, usePresentationMode } from '../presentationMode'
import { formatStockPrice, stockMarketInfo, stockQuoteTime } from './stocks'
import type { StockQuote } from './types'

export function StockQuoteDetails({ quote, shares }: { quote: StockQuote; shares?: string }) {
  const { enabled: presenting } = usePresentationMode()
  return <div className="inventory-stock-quote">
    <strong>{stockMarketInfo[quote.market].label} · {quote.symbol}</strong>
    {shares !== undefined && <span>股数／份额：{presentationValue(shares, presenting)}</span>}
    <span>股价：{presentationValue(formatStockPrice(quote.unitPrice, quote.currency), presenting)}</span>
    <span>{quote.kind === 'MONTH_END' ? '月末未复权收盘参考日期' : '行情时间'}：{stockQuoteTime(quote)}（{quote.timeZone}）</span>
    <span>抓取时间：{new Date(quote.fetchedAt).toLocaleString('zh-CN', { hour12: false })}</span>
    <small>{quote.source} · {quote.kind === 'MONTH_END' ? '历史日收盘参考价' : '最新可用常规交易行情'}
      {quote.delayMinutes !== null && quote.delayMinutes > 0 ? ` · 数据源标示延迟 ${quote.delayMinutes} 分钟` : ' · 时效以行情时间为准'}
    </small>
  </div>
}
