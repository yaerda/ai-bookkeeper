const messages: Readonly<Record<string, string>> = {
  CURRENCY_REQUIRES_REVIEW: '币种不明确或存在冲突，金额已留空。请确认并手工填写人民币金额。',
  NON_CNY_CURRENCY_REQUIRES_MANUAL_CONVERSION: '这项金额不是人民币，已留空。请自行换算并核对后填写人民币金额。',
  LOW_CONFIDENCE: 'AI 对此项把握较低，请逐项核对。',
  AMOUNT_MISSING: '图片中未找到可靠金额，请手工填写。',
  AMOUNT_REQUIRES_REVIEW: '金额需要核对，请手工确认后填写。',
  DATE_MISSING: '未找到日期，暂填今天；请确认实际记账日期。',
  DATE_REQUIRES_REVIEW: '日期识别不可靠，暂填今天；请确认实际记账日期。',
  CATEGORY_REQUIRES_REVIEW: '分类尚未确认，请选择当前账本中的分类。',
  DISCOUNT_REQUIRES_REVIEW: '优惠项目未作为独立收入保存，请核对折扣是否已计入各项实付金额。',
  TOTAL_ROW_REMOVED: '已移除重复的合计行，只保留分项草稿。',
  TOTAL_ONLY_REVIEW: '图片只提供了合计，已按单项草稿保留，请确认后再保存。',
  SUMMARY_TYPE_REQUIRES_REVIEW: '识别合计的收支方向与分项不一致，请核对。',
  MIXED_DIRECTIONS_REVIEW: '图片同时包含收入与支出，将分别汇总，不合并为一笔。',
  SUMMARY_AMOUNT_REQUIRES_REVIEW: '识别合计不可靠，未显示为可用金额，请核对分项。',
  POSSIBLE_TOTAL_DUPLICATION: '此项可能是重复合计，金额已留空，请核对或删除。',
  TOTAL_MISMATCH: '分项金额与图片合计不一致，请核对优惠、退款及遗漏项目。',
  ITEM_AMOUNTS_INCOMPLETE: '部分项目金额尚未确认，不计入已选合计。',
}

export function aiWarningMessage(warning: string) {
  return Object.hasOwn(messages, warning) ? messages[warning] : warning
}
