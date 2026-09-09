const CHINA_OFFSET_MINUTES = 8 * 60
const DAY_MS = 86_400_000

function pad(value: number) {
  return String(value).padStart(2, '0')
}

function utcFromChinaLocal(
  year: number, month: number, day: number, hours: number, minutes: number, seconds: number,
) {
  return Date.UTC(year, month - 1, day, hours, minutes - CHINA_OFFSET_MINUTES, seconds, 0)
}

export function parseChinaTimestampText(value: string) {
  const text = value.trim()
  const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text)
  if (!match) throw new Error('交易时间格式无效')
  const [, yearText, monthText, dayText, hourText, minuteText, secondText = '00'] = match
  const year = Number(yearText)
  const month = Number(monthText)
  const day = Number(dayText)
  const hours = Number(hourText)
  const minutes = Number(minuteText)
  const seconds = Number(secondText)
  if (![year, month, day, hours, minutes, seconds].every(Number.isInteger) ||
    month < 1 || month > 12 || day < 1 || day > 31 || hours < 0 || hours > 23 || minutes < 0 || minutes > 59 || seconds < 0 || seconds > 59) {
    throw new Error('交易时间无效')
  }
  const millis = utcFromChinaLocal(year, month, day, hours, minutes, seconds)
  const normalized = formatChinaTimestamp(millis)
  if (normalized !== `${yearText}-${monthText.padStart(2, '0')}-${dayText.padStart(2, '0')} ${pad(hours)}:${pad(minutes)}:${pad(seconds)}`) {
    throw new Error('交易时间无效')
  }
  return {
    occurredAtText: normalized,
    occurredAtMillis: millis,
    dateInput: normalized.slice(0, 10),
  }
}

export function chinaDateParts(millis: number) {
  if (!Number.isFinite(millis)) throw new Error('交易时间无效')
  const adjusted = new Date(millis + CHINA_OFFSET_MINUTES * 60_000)
  const year = adjusted.getUTCFullYear()
  const month = adjusted.getUTCMonth() + 1
  const day = adjusted.getUTCDate()
  const hours = adjusted.getUTCHours()
  const minutes = adjusted.getUTCMinutes()
  const seconds = adjusted.getUTCSeconds()
  return { year, month, day, hours, minutes, seconds }
}

export function formatChinaTimestamp(millis: number) {
  const parts = chinaDateParts(millis)
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)} ${pad(parts.hours)}:${pad(parts.minutes)}:${pad(parts.seconds)}`
}

export function chinaDateValue(millis: number) {
  return formatChinaTimestamp(millis).slice(0, 10)
}

export function replaceChinaDate(millis: number, nextDateInput: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(nextDateInput)
  if (!match) throw new Error('交易日期无效')
  const { hours, minutes, seconds } = chinaDateParts(millis)
  const next = utcFromChinaLocal(Number(match[1]), Number(match[2]), Number(match[3]), hours, minutes, seconds)
  if (chinaDateValue(next) !== nextDateInput) throw new Error('交易日期无效')
  return next
}

export function chinaCalendarDayKey(millis: number) {
  const adjusted = Math.floor((millis + CHINA_OFFSET_MINUTES * 60_000) / DAY_MS)
  return adjusted
}
