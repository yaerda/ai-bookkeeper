export interface CsvLimits {
  maxRows: number
  maxCells: number
  maxCellChars: number
}

export function parseCsv(text: string, limits: CsvLimits) {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  let closedQuote = false
  let fieldStarted = false
  let cells = 0
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          cell += '"'
          if (cell.length > limits.maxCellChars) throw new Error('CSV 单元格内容超出支持范围')
          index++
        } else { quoted = false; closedQuote = true }
      } else {
        cell += char
        if (cell.length > limits.maxCellChars) throw new Error('CSV 单元格内容超出支持范围')
      }
      continue
    }
    if (closedQuote && char !== ',' && char !== '\r' && char !== '\n') throw new Error('CSV 引号结束后存在非法字符')
    if (char === '"') {
      if (cell.length > 0) throw new Error('CSV 引号位置无效')
      quoted = true
      fieldStarted = true
      continue
    }
    if (char === ',') {
      row.push(cell)
      cells++
      if (cells > limits.maxCells) throw new Error('CSV 单元格数量超出支持范围')
      cell = ''
      closedQuote = false
      fieldStarted = false
      continue
    }
    if (char === '\r') {
      row.push(cell)
      cells++
      if (cells > limits.maxCells) throw new Error('CSV 单元格数量超出支持范围')
      rows.push(row)
      if (rows.length > limits.maxRows) throw new Error('CSV 行数超出支持范围')
      row = []
      cell = ''
      closedQuote = false
      fieldStarted = false
      if (text[index + 1] === '\n') index++
      continue
    }
    if (char === '\n') {
      row.push(cell)
      cells++
      if (cells > limits.maxCells) throw new Error('CSV 单元格数量超出支持范围')
      rows.push(row)
      if (rows.length > limits.maxRows) throw new Error('CSV 行数超出支持范围')
      row = []
      cell = ''
      closedQuote = false
      fieldStarted = false
      continue
    }
    cell += char
    fieldStarted = true
    if (cell.length > limits.maxCellChars) throw new Error('CSV 单元格内容超出支持范围')
  }
  if (quoted) throw new Error('CSV 引号未闭合')
  if (fieldStarted || cell || row.length > 0) {
    row.push(cell)
    cells++
    if (cells > limits.maxCells) throw new Error('CSV 单元格数量超出支持范围')
    rows.push(row)
    if (rows.length > limits.maxRows) throw new Error('CSV 行数超出支持范围')
  }
  return rows
}

export function findHeaderRow(rows: readonly string[][], headers: readonly string[]) {
  return rows.findIndex((row) => headers.every((header, index) => row[index]?.trim() === header))
}

export function decodeCsvText(bytes: Uint8Array, validator: (text: string) => boolean) {
  const attempts = ['utf-8', 'gb18030'] as const
  for (const attempt of attempts) {
    try {
      const decoded = new TextDecoder(attempt, { fatal: true }).decode(bytes).replace(/^\uFEFF/, '')
      if (validator(decoded)) return { text: decoded, encoding: attempt }
    } catch {}
  }
  throw new Error('CSV 编码或表头无法识别，请确认导出的是支付宝交易明细原始文件')
}
