import { normalizeInventoryMoney } from '../inventory/money'
import type { TransactionType } from '../types'
import { decodeCsvText, findHeaderRow, parseCsv } from './csv'
import { parseChinaTimestampText } from './chinaTime'
import { deterministicUuid, sha256Hex } from './hash'
import { parseXlsxRows } from './xlsx'
import type { ParsedStatementFile, StatementAnomaly, StatementDirection, StatementProvider, StatementSourceRow } from './types'
import { joinSafeNote, nonBlank } from './text'
import { isSettledYuebaoYield, isYuebaoAutoTransfer, isYuebaoYield } from './yuebao'
import { isAlipayInvestmentPurchase } from './investment'

const alipayHeaders = ['交易时间', '交易分类', '交易对方', '对方账号', '商品说明', '收/支', '金额', '收/付款方式', '交易状态', '交易订单号', '商家订单号', '备注'] as const
const wechatHeaders = ['交易时间', '交易类型', '交易对方', '商品', '收/支', '金额(元)', '支付方式', '当前状态', '交易单号', '商户单号', '备注'] as const
const alipaySettled = new Set(['交易成功', '支付成功'])
const wechatSettled = new Set(['支付成功', '交易成功', '已转账', '已存入零钱', '对方已收钱', '已收钱'])
const fileLimits = {
  csvBytes: 2 * 1024 * 1024,
  xlsxBytes: 2 * 1024 * 1024,
  csvRows: 10_000,
  csvCells: 200_000,
  csvCellChars: 4_000,
} as const

function sourceIdentifier(value: string | undefined) {
  const id = value?.trim()
  return !id || /^[/-]+$/.test(id) || /^(?:n\/a|null|无|未知)$/i.test(id) ? null : id
}

function amountMinorFromText(value: string) {
  const text = value.trim()
  if (!text) return { amountText: '', amountMinor: null, anomaly: null as StatementAnomaly | null }
  if (/[A-Za-z$€£HKDUSD]/i.test(text)) {
    return {
      amountText: text,
      amountMinor: null,
      anomaly: { code: 'NON_CNY_INPUT', severity: 'review', message: '金额含有非人民币或不明确币种标记，需人工核对。' } satisfies StatementAnomaly,
    }
  }
  try {
    const normalized = normalizeInventoryMoney(text.replace(/^[¥￥]/, ''))
    const [whole, fraction = '00'] = normalized.split('.')
    return { amountText: normalized, amountMinor: BigInt(whole) * 100n + BigInt(fraction), anomaly: null }
  } catch {
    return {
      amountText: text,
      amountMinor: null,
      anomaly: { code: 'AMOUNT_REQUIRES_REVIEW', severity: 'review', message: '金额格式无法安全识别为人民币两位小数，需人工核对。' } satisfies StatementAnomaly,
    }
  }
}

function rowSeed(provider: StatementProvider, row: {
  rowNumber: number
  occurredAtText: string
  direction: StatementDirection
  amountText: string
  merchantName: string | null
  description: string | null
  status: string
}) {
  return [provider, row.rowNumber, row.occurredAtText, row.direction, row.amountText, row.merchantName ?? '', row.description ?? '', row.status].join('|')
}

function inferFallbackType(direction: StatementDirection, status: string): TransactionType | null {
  if (direction === 'INCOME') return 'INCOME'
  if (direction === 'EXPENSE') return 'EXPENSE'
  return /退款/.test(status) ? 'INCOME' : null
}

async function finalizeRows(
  provider: StatementProvider, ledgerId: string, fileFingerprint: string, rows: Omit<StatementSourceRow, 'syncId'>[],
) {
  const counts = new Map<string, number>()
  for (const row of rows) {
    const key = row.externalId ?? `fallback:${rowSeed(provider, row)}`
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const seen = new Map<string, number>()
  const completed: StatementSourceRow[] = []
  for (const row of rows) {
    if (row.amountMinor === 0n) row.anomalies.push({
      code: 'ZERO_AMOUNT', severity: 'excluded', message: '源账单金额为0元，默认排除，不计入收入或支出。',
    })
    const duplicate = row.externalId ? counts.get(row.externalId)! > 1 : false
    if (!row.externalId) row.anomalies.push({ code: 'MISSING_EXTERNAL_ID', severity: 'review', message: '源账单缺少外部交易号，已改用文件指纹和行内容生成稳定编号。' })
    else if (duplicate) row.anomalies.push({ code: 'DUPLICATE_EXTERNAL_ID', severity: 'review', message: '同一文件里外部交易号重复，已改用行级指纹避免误合并。' })
    const key = row.externalId && !duplicate
      ? `id:${provider}|${ledgerId}|${row.externalId}`
      : `fallback:${provider}|${ledgerId}|${fileFingerprint}|${rowSeed(provider, row)}`
    const occurrence = (seen.get(key) ?? 0) + 1
    seen.set(key, occurrence)
    const syncId = await deterministicUuid(`${key}|${occurrence}`)
    completed.push({ ...row, syncId })
  }
  return completed
}

async function parseAlipay(bytes: Uint8Array, fileName: string, ledgerId: string, fileFingerprint: string): Promise<ParsedStatementFile> {
  const decoded = decodeCsvText(bytes, (text) => text.includes(alipayHeaders[0]) && text.includes(alipayHeaders[8]))
  const rows = parseCsv(decoded.text, { maxRows: fileLimits.csvRows, maxCells: fileLimits.csvCells, maxCellChars: fileLimits.csvCellChars })
  const headerIndex = findHeaderRow(rows, alipayHeaders)
  if (headerIndex < 0) throw new Error('未找到支付宝账单表头')
  const parsed: Omit<StatementSourceRow, 'syncId'>[] = []
  for (let rowIndex = headerIndex + 1; rowIndex < rows.length; rowIndex++) {
    const row = rows[rowIndex]
    if (!row.some((value) => value?.trim())) continue
    const timestamp = parseChinaTimestampText(row[0] ?? '')
    const directionLabel = (row[5] ?? '').trim()
    const direction: StatementDirection = directionLabel === '收入' ? 'INCOME' : directionLabel === '支出' ? 'EXPENSE' : 'NON_FINANCIAL'
    const amount = amountMinorFromText(row[6] ?? '')
    const anomalies: StatementAnomaly[] = []
    if (amount.anomaly) anomalies.push(amount.anomaly)
    const status = (row[8] ?? '').trim()
    const description = nonBlank(row[4])
    const sourceCategory = nonBlank(row[1]) ?? '未提供'
    const merchantName = nonBlank(row[2])
    const yieldDescription = isYuebaoYield({ description, sourceCategory, merchantName })
    const incomeRule = direction !== 'EXPENSE' && isSettledYuebaoYield(status) && yieldDescription
      ? 'YUEBAO_YIELD' as const : undefined
    if (yieldDescription && direction === 'EXPENSE') anomalies.push({
      code: 'TYPE_REQUIRES_REVIEW', severity: 'review', message: '记录标记为余额宝收益，但源收支标记为支出，请人工核对。',
    })
    if (isYuebaoAutoTransfer(description)) anomalies.push({
      code: 'YUEBAO_AUTO_TRANSFER', severity: 'excluded', message: '余额自动转入余额宝属于内部资金划转，默认排除，不计入收入或支出。',
    })
    if (isAlipayInvestmentPurchase(directionLabel, sourceCategory, description)) anomalies.push({
      code: 'INVESTMENT_PURCHASE', severity: 'excluded', message: '源账单为“不计收支”的投资理财买入，默认排除，不计入收入或支出。',
    })
    if (direction === 'NON_FINANCIAL' && !incomeRule) anomalies.push({
      code: 'NON_FINANCIAL_DIRECTION', severity: 'review', message: '支付宝此行标记为“不计收支”；仅在核对退款关系后才应决定是否导入。',
    })
    else if (direction === 'EXPENSE' && status === '交易关闭') anomalies.push({
      code: 'UNSETTLED_STATUS', severity: 'excluded', message: '支付宝源账单状态为“交易关闭”，默认不作为普通支出导入。',
    })
    else if (!alipaySettled.has(status) && !incomeRule) anomalies.push({
      code: 'UNSETTLED_STATUS', severity: 'review', message: '该状态不是已结算成功交易，默认不直接当作普通收支导入。',
    })
    parsed.push({
      rowId: `ALIPAY:${rowIndex + 1}`,
      provider: 'ALIPAY',
      rowNumber: rowIndex + 1,
      ...timestamp,
      sourceCategory,
      merchantName,
      accountRef: nonBlank(row[3]),
      description,
      noteText: nonBlank(row[11]),
      paymentMethod: nonBlank(row[7]),
      direction,
      transactionType: incomeRule ? 'INCOME' : inferFallbackType(direction, status),
      ...(incomeRule ? { incomeRule } : {}),
      amountText: amount.amountText,
      amountMinor: amount.amountMinor,
      status,
      externalId: sourceIdentifier(row[9]),
      merchantOrderId: sourceIdentifier(row[10]),
      anomalies,
    })
  }
  const byMerchantOrder = new Map<string, StatementSourceRow[]>()
  const finalized = await finalizeRows('ALIPAY', ledgerId, fileFingerprint, parsed)
  for (const row of finalized) {
    if (!row.merchantOrderId) continue
    const list = byMerchantOrder.get(row.merchantOrderId) ?? []
    list.push(row)
    byMerchantOrder.set(row.merchantOrderId, list)
  }
  for (const row of finalized) {
    if (row.direction !== 'NON_FINANCIAL' || row.status !== '退款成功' || !row.merchantOrderId || row.amountMinor === null) continue
    const candidates = (byMerchantOrder.get(row.merchantOrderId) ?? []).filter((candidate) =>
      candidate.rowId !== row.rowId &&
      candidate.direction === 'EXPENSE' &&
      candidate.status === '交易关闭' &&
      candidate.amountMinor === row.amountMinor &&
      candidate.occurredAtMillis <= row.occurredAtMillis &&
      candidate.merchantName === row.merchantName)
    if (candidates.length !== 1) continue
    const expense = candidates[0]
    const refunds = (byMerchantOrder.get(row.merchantOrderId) ?? []).filter((candidate) =>
      candidate.direction === 'NON_FINANCIAL' && candidate.status === '退款成功' &&
      candidate.amountMinor === expense.amountMinor && candidate.merchantName === expense.merchantName &&
      candidate.occurredAtMillis >= expense.occurredAtMillis)
    if (refunds.length !== 1) continue
    expense.anomalies = expense.anomalies.filter((item) => item.code !== 'UNSETTLED_STATUS')
    expense.anomalies.push({
      code: 'CONFIRMED_REFUND_OFFSET',
      severity: 'excluded',
      message: '已通过商家订单号、商户与金额显式确认这笔支出被后续退款对冲，默认不导入。',
    })
    row.anomalies = row.anomalies.filter((item) => item.code !== 'NON_FINANCIAL_DIRECTION')
    row.anomalies.push({
      code: 'CONFIRMED_REFUND_OFFSET',
      severity: 'excluded',
      message: '这笔“不计收支”退款已与前序支出显式关联，默认作为对冲项排除。',
    })
  }
  return {
    provider: 'ALIPAY',
    fileName,
    fileFingerprint,
    timeZone: 'Asia/Shanghai',
    warnings: [
      '支付宝账单按导出时间文本解析，默认视为北京时间（UTC+8）。',
      '请导出“全部交易”，并保留“不计收支”行，才能正确识别退款对冲关系。',
      decoded.encoding === 'gb18030' ? '该 CSV 已按 GB18030 解码。' : '该 CSV 已按 UTF-8 解码。',
    ],
    rows: finalized,
  }
}

async function parseWechat(bytes: Uint8Array, fileName: string, ledgerId: string, fileFingerprint: string): Promise<ParsedStatementFile> {
  const workbookRows = parseXlsxRows(bytes)
  const rowList = [...workbookRows.entries()].sort((left, right) => left[0] - right[0])
  const headerIndex = rowList.findIndex(([, row]) => wechatHeaders.every((header, index) => row[index]?.trim() === header))
  if (headerIndex < 0) throw new Error('未找到微信账单表头')
  const parsed: Omit<StatementSourceRow, 'syncId'>[] = []
  for (let index = headerIndex + 1; index < rowList.length; index++) {
    const [rowNumber, row] = rowList[index]
    if (!row.some((value) => value?.trim())) continue
    const timestamp = parseChinaTimestampText(row[0] ?? '')
    const directionLabel = (row[4] ?? '').trim()
    const direction: StatementDirection = directionLabel === '收入' ? 'INCOME' : directionLabel === '支出' ? 'EXPENSE' : 'NON_FINANCIAL'
    const amount = amountMinorFromText(row[5] ?? '')
    const status = (row[7] ?? '').trim()
    const anomalies: StatementAnomaly[] = []
    if (amount.anomaly) anomalies.push(amount.anomaly)
    if (direction === 'EXPENSE' && status === '已全额退款') anomalies.push({
      code: 'SOURCE_FULLY_REFUNDED',
      severity: 'excluded',
      message: '源账单已明确标记这笔支出为“已全额退款”；跳过导入不会撤销任何既有账目。',
    })
    else if (direction === 'EXPENSE' && status.includes('退款')) anomalies.push({
      code: 'PARTIAL_REFUND',
      severity: 'review',
      message: '该支出包含退款状态，但不能安全推断应抵扣多少；默认未勾选，请人工复核。',
    })
    else if (direction === 'INCOME' && status.includes('退款')) anomalies.push({
      code: 'UNLINKED_REFUND',
      severity: 'review',
      message: '微信退款收入缺少可验证原单关联；默认未勾选，请人工复核。',
    })
    else if (direction === 'NON_FINANCIAL') anomalies.push({
      code: 'NON_FINANCIAL_DIRECTION', severity: 'review', message: '源账单未标记为收入或支出，请人工判断是否需要入账。',
    })
    else if (!wechatSettled.has(status)) anomalies.push({
      code: 'UNSETTLED_STATUS', severity: 'review', message: '该状态不是已确认支持的成功交易状态，默认未勾选，请人工复核。',
    })
    parsed.push({
      rowId: `WECHAT:${rowNumber}`,
      provider: 'WECHAT',
      rowNumber,
      ...timestamp,
      sourceCategory: nonBlank(row[1]) ?? '未提供',
      merchantName: nonBlank(row[2]),
      accountRef: null,
      description: nonBlank(row[3]),
      noteText: nonBlank(row[10]),
      paymentMethod: nonBlank(row[6]),
      direction,
      transactionType: inferFallbackType(direction, status),
      amountText: amount.amountText,
      amountMinor: amount.amountMinor,
      status,
      externalId: sourceIdentifier(row[8]),
      merchantOrderId: sourceIdentifier(row[9]),
      anomalies,
    })
  }
  return {
    provider: 'WECHAT',
    fileName,
    fileFingerprint,
    timeZone: 'Asia/Shanghai',
    warnings: [
      '微信账单按导出时间文本解析，默认视为北京时间（UTC+8）。',
      '微信退款收入行通常缺少可靠原单链接；完整与部分退款默认都需要人工复核。',
    ],
    rows: await finalizeRows('WECHAT', ledgerId, fileFingerprint, parsed),
  }
}

export async function parseStatementFile(file: File, ledgerId: string) {
  const lower = (file.name || 'statement').toLocaleLowerCase('en-US')
  const maxBytes = lower.endsWith('.csv') ? fileLimits.csvBytes : lower.endsWith('.xlsx') ? fileLimits.xlsxBytes : 0
  if (!maxBytes) throw new Error('仅支持支付宝 CSV 或微信 XLSX 账单')
  if (!Number.isFinite(file.size) || file.size < 1 || file.size > maxBytes) {
    throw new Error(`账单文件体积超出支持范围（最大 ${Math.floor(maxBytes / 1024)} KB）`)
  }
  const bytes = new Uint8Array(await file.arrayBuffer())
  const fileFingerprint = await sha256Hex(bytes)
  const name = file.name || 'statement'
  if (lower.endsWith('.csv')) return parseAlipay(bytes, name, ledgerId, fileFingerprint)
  return parseWechat(bytes, name, ledgerId, fileFingerprint)
}

export function defaultRowNote(row: StatementSourceRow) {
  return joinSafeNote(row.description, row.noteText)
}
