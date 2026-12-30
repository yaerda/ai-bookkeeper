import type { LedgerCategory, TransactionType } from '../types'
import type { AiCategoryMatch } from '../ai/types'
import type { ParsedStatementFile, StatementReviewRow, StatementRowDraft, StatementSourceRow } from './types'

export interface StatementCategoryMatch {
  key: string
  sourceCategory: string
  type: TransactionType | null
  rowCount: number
  categoryId: number | null
  incomeRule?: 'YUEBAO_YIELD'
  confidence?: number
  reason: 'exact' | 'alias' | 'manual' | 'unmatched' | 'ambiguous' | 'unavailable' | 'untyped' | 'yuebao-yield' | 'ai' | 'ai-review'
}

interface CategoryRule {
  type: TransactionType
  names: readonly string[]
  fallback?: readonly string[]
}

const alipayRules: readonly CategoryRule[] = [
  { type: 'EXPENSE', names: ['餐饮美食', '餐饮', '美食', '餐饮支出'] },
  { type: 'EXPENSE', names: ['交通出行', '交通', '出行', '交通费'] },
  { type: 'EXPENSE', names: ['服饰装扮', '服饰', '服装', '衣服'] },
  { type: 'EXPENSE', names: ['日用百货', '生活日用', '日用', '日用品'], fallback: ['购物'] },
  { type: 'EXPENSE', names: ['数码电器', '数码', '电器'], fallback: ['购物'] },
  { type: 'EXPENSE', names: ['购物消费', '购物'] },
  { type: 'EXPENSE', names: ['文化休闲', '休闲娱乐', '娱乐', '休闲'] },
  { type: 'EXPENSE', names: ['住房物业', '居住', '住房', '房租'] },
  { type: 'EXPENSE', names: ['家居家装', '家居', '家装'], fallback: ['居住'] },
  { type: 'EXPENSE', names: ['生活缴费', '水电燃气', '水电费'], fallback: ['居住'] },
  { type: 'EXPENSE', names: ['医疗健康', '医疗', '看病', '医药'] },
  { type: 'EXPENSE', names: ['教育培训', '教育', '培训', '学习'] },
  { type: 'EXPENSE', names: ['通讯物流', '通讯', '通信', '话费', '话费充值'] },
  { type: 'EXPENSE', names: ['爱车养车', '养车', '汽车养护'], fallback: ['交通'] },
  { type: 'EXPENSE', names: ['酒店旅游', '旅游', '旅行'] },
  { type: 'EXPENSE', names: ['美容美发', '美容', '美发', '美妆'] },
  { type: 'EXPENSE', names: ['运动户外', '运动', '健身', '体育'] },
  { type: 'EXPENSE', names: ['母婴亲子', '母婴', '育儿'] },
  { type: 'EXPENSE', names: ['宠物服务', '宠物', '宠物用品'] },
  { type: 'EXPENSE', names: ['人情往来', '人情', '礼金', '送礼'] },
  { type: 'INCOME', names: ['工资薪水', '工资', '工资收入', '薪资'] },
  { type: 'INCOME', names: ['奖金', '奖金收入'] },
  { type: 'INCOME', names: ['兼职', '兼职收入'] },
  { type: 'INCOME', names: ['投资理财', '理财', '理财收益', '投资收益'] },
  { type: 'INCOME', names: ['红包', '红包收入'] },
  { type: 'INCOME', names: ['其他', '其他收入', '其它收入'] },
]

function normalizedName(value: string) {
  return value.normalize('NFKC').replace(/\s+/gu, '').toLocaleLowerCase('zh-CN')
}

function catalogKey(type: TransactionType, name: string) {
  return JSON.stringify([type, normalizedName(name)])
}

const rulesByCategory = new Map(alipayRules.flatMap((rule) => rule.names.map((name) => [catalogKey(rule.type, name), rule] as const)))

const wechatNoisePattern = /^(?:\/|-|无|无商品说明|商户消费|扫二维码付款|二维码收款)$/u
const wechatGenericCategoryPattern = /^(?:|\/|-|未提供|其他|其它|商户消费|扫二维码付款|二维码收款|转账|群收款|赞赏码|面对面收付款|亲属卡交易|零钱提现|零钱充值|信用卡还款|微信红包（.*）|微信红包\(.*\))$/u

function cleanWechatSnippet(value: string | null | undefined, maxLen: number): string {
  if (!value) return ''
  const cleaned = value
    .normalize('NFKC')
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\d{6,}/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
  if (!cleaned || wechatNoisePattern.test(cleaned)) return ''
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen).trim() : cleaned
}

export function statementMatchLabel(
  source: Pick<StatementSourceRow, 'provider' | 'sourceCategory'> & { merchantName?: string | null; description?: string | null },
): string {
  if (source.provider !== 'WECHAT') return source.sourceCategory
  const normalizedSource = normalizedName(source.sourceCategory)
  if (!wechatGenericCategoryPattern.test(normalizedSource)) return source.sourceCategory
  const merchant = cleanWechatSnippet(source.merchantName, 45)
  const desc = cleanWechatSnippet(source.description, 45)
  if (merchant && desc && normalizedName(merchant) !== normalizedName(desc) && !normalizedName(desc).includes(normalizedName(merchant))) {
    return `${merchant} · ${desc}`.slice(0, 90).trim()
  }
  if (merchant) return merchant
  if (desc) return desc
  return source.sourceCategory
}

export function statementCategoryKey(
  source: Pick<StatementSourceRow, 'provider' | 'sourceCategory' | 'incomeRule'> & { merchantName?: string | null; description?: string | null },
  type: TransactionType | null,
) {
  const label = statementMatchLabel(source)
  const parts = [source.provider, type, normalizedName(label)]
  if (source.incomeRule) parts.push(source.incomeRule)
  return JSON.stringify(parts)
}

export function matchStatementCategories(
  parsed: ParsedStatementFile | null,
  categories: readonly LedgerCategory[],
  overrides: ReadonlyMap<string, number | null> = new Map(),
  aiMatches: ReadonlyMap<string, Pick<AiCategoryMatch, 'categoryId' | 'confidence'>> = new Map(),
): StatementCategoryMatch[] {
  if (!parsed) return []
  const byId = new Map(categories.map((category) => [category.id, category]))
  const catalog = new Map<string, LedgerCategory[]>()
  for (const category of byId.values()) {
    const key = catalogKey(category.type, category.name)
    const entries = catalog.get(key) ?? []
    entries.push(category)
    catalog.set(key, entries)
  }
  const distinct = new Map<string, { source: StatementSourceRow; count: number }>()
  for (const source of parsed.rows) {
    const key = statementCategoryKey(source, source.transactionType)
    const group = distinct.get(key)
    if (group) group.count++
    else distinct.set(key, { source, count: 1 })
  }
  return [...distinct].map(([key, { source, count }]): StatementCategoryMatch => {
    const type = source.transactionType
    const label = statementMatchLabel(source)
    const base = { key, sourceCategory: label, type, rowCount: count, categoryId: null, incomeRule: source.incomeRule }
    if (!type) return { ...base, reason: 'untyped' }
    if (overrides.has(key)) {
      const id = overrides.get(key)
      if (id === null) return { ...base, reason: 'manual' }
      const category = id === undefined ? undefined : byId.get(id)
      return category?.type === type
        ? { ...base, categoryId: category.id, reason: 'manual' }
        : { ...base, reason: 'unavailable' }
    }
    const preferredIncomeCategory = type !== 'INCOME' ? null
      : source.incomeRule === 'YUEBAO_YIELD' ? '理财'
        : source.provider === 'WECHAT' && normalizedName(source.sourceCategory) === '微信红包' ? '红包' : null
    if (preferredIncomeCategory) {
      const candidates = catalog.get(catalogKey('INCOME', preferredIncomeCategory)) ?? []
      return candidates.length === 1
        ? { ...base, categoryId: candidates[0].id, reason: source.incomeRule === 'YUEBAO_YIELD' ? 'yuebao-yield' : 'alias' }
        : { ...base, reason: candidates.length ? 'ambiguous' : 'unmatched' }
    }
    if (!normalizedName(label) || label === '未提供') return { ...base, reason: 'unmatched' }
    const exact = catalog.get(catalogKey(type, label)) ?? []
    if (exact.length) return exact.length === 1
      ? { ...base, categoryId: exact[0].id, reason: 'exact' }
      : { ...base, reason: 'ambiguous' }
    const suggestion = aiMatches.get(key)
    if (suggestion) {
      if (suggestion.categoryId === null || suggestion.confidence < 0.8) return { ...base, reason: 'ai-review', confidence: suggestion.confidence }
      const category = byId.get(suggestion.categoryId)
      return category?.type === type
        ? { ...base, categoryId: category.id, reason: 'ai', confidence: suggestion.confidence }
        : { ...base, reason: 'unavailable' }
    }
    const rule = source.provider === 'ALIPAY' ? rulesByCategory.get(catalogKey(type, source.sourceCategory)) : undefined
    if (rule) {
      for (const names of [rule.names, rule.fallback ?? []]) {
        const candidates = new Map(names.flatMap((name) => (catalog.get(catalogKey(type, name)) ?? [])
          .map((category) => [category.id, category] as const)))
        if (candidates.size > 1) return { ...base, reason: 'ambiguous' }
        const [match] = candidates.values()
        if (match) return { ...base, categoryId: match.id, reason: 'alias' }
      }
    }
    return { ...base, reason: 'unmatched' }
  }).sort((left, right) => left.sourceCategory.localeCompare(right.sourceCategory, 'zh-CN') ||
    (left.type ?? '').localeCompare(right.type ?? ''))
}

function editableCategoryRow(row: StatementReviewRow) {
  return row.state === 'PENDING' && !row.submitted && !row.exactImported && (!row.excludedByDefault || row.selected)
}

export function actionableCategoryMatches(matches: readonly StatementCategoryMatch[], rows: readonly StatementReviewRow[]) {
  const counts = new Map<string, number>()
  for (const row of rows) {
    if (!editableCategoryRow(row)) continue
    const key = statementCategoryKey(row, row.type)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return matches.flatMap((match) => counts.has(match.key) ? [{ ...match, rowCount: counts.get(match.key)! }] : [])
}

export function aiCategoryCandidates(
  matches: readonly StatementCategoryMatch[], rows: readonly StatementReviewRow[], drafts: Readonly<Record<string, StatementRowDraft>>,
) {
  const needed = new Set(rows.filter((row) => editableCategoryRow(row) && row.type &&
    row.selectionMode !== 'exclude' && !drafts[row.id]?.categoryTouched).map((row) => statementCategoryKey(row, row.type)))
  return matches.filter((match) => needed.has(match.key) && match.type && !match.incomeRule &&
    match.sourceCategory !== '未提供' && normalizedName(match.sourceCategory) && !['exact', 'manual'].includes(match.reason))
}
