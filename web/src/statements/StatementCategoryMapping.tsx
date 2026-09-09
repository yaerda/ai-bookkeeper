import type { LedgerCategory } from '../types'
import { categoriesForType } from '../categories'
import type { StatementCategoryMatch } from './categoryMatching'

function matchLabel(match: StatementCategoryMatch) {
  switch (match.reason) {
    case 'exact': return '名称匹配'
    case 'alias': return '规则匹配'
    case 'manual': return match.categoryId === null ? '逐笔选择' : '已统一指定'
    case 'yuebao-yield': return '收益默认归入理财'
    case 'ai': return `AI 匹配${match.confidence === undefined ? '' : ` · ${Math.round(match.confidence * 100)}%`}`
    case 'ai-review': return 'AI 未能确定，请选择'
    case 'ambiguous': return '多个候选，请选择'
    case 'unavailable': return '原分类已不可用'
    case 'untyped': return '先在表格确定收支'
    default: return '待匹配'
  }
}

export function StatementCategoryMapping({ matches, ignoredRows = 0, categories, disabled, onChange }: {
  matches: readonly StatementCategoryMatch[]
  ignoredRows?: number
  categories: LedgerCategory[]
  disabled: boolean
  onChange: (key: string, categoryId: number | null | undefined) => void
}) {
  const matched = matches.filter((match) => match.categoryId !== null)
  return <section className="statement-category-mapping" aria-label="支付宝分类匹配">
    <div className="statement-category-map-heading"><strong>支付宝分类匹配</strong><span className="statement-muted">{matched.length} / {matches.length} 类已匹配 · {matched.reduce((count, match) => count + match.rowCount, 0)} 行</span></div>
    <p className="statement-note">收入分类与支出分类是两套目录；同名来源（如交通出行）可能同时有支出和退款收入，不能跨类型套用。选择一次应用到同类账目；逐笔修改、冻结内容及已取消的勾选不会被覆盖。</p>
    {ignoredRows > 0 && <p className="statement-note">{ignoredRows} 行已默认排除、已导入或已冻结，不作为待匹配项；例如已排除的退款不需要补选收入分类。</p>}
    {!matches.length && <p className="statement-note">当前没有需要分类匹配的待处理记录。</p>}
    <div className="statement-category-map-list">
      {matches.map((match) => <label className="statement-category-map-row" key={match.key}>
        <span><span className={`statement-category-kind ${match.type?.toLowerCase() ?? 'untyped'}`}>{match.type === 'EXPENSE' ? '支出分类' : match.type === 'INCOME' ? '收入分类' : '收支待判断'}</span><strong>{match.sourceCategory}</strong><small>{match.rowCount} 行{match.incomeRule === 'YUEBAO_YIELD' ? ' · 余额宝收益发放' : ''}</small></span>
        <select aria-label={`${match.sourceCategory}（${match.type === 'EXPENSE' ? '支出' : match.type === 'INCOME' ? '收入' : '收支待判断'}）对应的账本分类`}
          value={match.categoryId ?? ''} disabled={disabled || !match.type}
          onChange={(event) => onChange(match.key, event.target.value === 'auto' ? undefined : event.target.value ? Number(event.target.value) : null)}>
          <option value="">{match.type === 'EXPENSE' ? '请选择支出分类' : match.type === 'INCOME' ? '请选择收入分类' : '先判断收入或支出'}</option>
          <option value="auto">重新自动匹配</option>
          {match.type && categoriesForType(categories, match.type).map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
        </select>
        <small className={match.categoryId === null ? 'statement-muted' : 'statement-category-matched'}>{matchLabel(match)}</small>
      </label>)}
    </div>
  </section>
}
