import { DOMParser, ParseError } from '@xmldom/xmldom'
import type { Document as XmlDocument, Element as XmlElement } from '@xmldom/xmldom'
import { unzipEntries } from './zip'
import { parseChinaTimestampText } from './chinaTime'

const workbookLimits = {
  maxEntries: 64,
  maxCompressedBytes: 2 * 1024 * 1024,
  maxUncompressedBytes: 12 * 1024 * 1024,
  maxXmlBytes: 3 * 1024 * 1024,
} as const

const spreadsheetNs = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const packageNs = 'http://schemas.openxmlformats.org/package/2006/relationships'
const officeDocumentRelationships = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const builtinDateFormats = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47])

function xmlText(bytes: Uint8Array) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '')
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error('XLSX XML 不允许 DTD 或实体声明')
  return text
}

function parseXmlDocument(xml: string, rootName: string, namespaceUri: string) {
  let malformed = false
  let document: XmlDocument
  try {
    document = new DOMParser({ onError() { malformed = true } }).parseFromString(xml, 'application/xml')
  } catch (reason) {
    if (reason instanceof ParseError) throw new Error('XLSX XML 无法安全解析')
    throw reason
  }
  if (!document || malformed) throw new Error('XLSX XML 无法安全解析')
  const root = document.documentElement
  if (!root || root.localName !== rootName || root.namespaceURI !== namespaceUri) {
    throw new Error(`XLSX XML 根节点无效：${rootName}`)
  }
  return document
}

function elements(parent: XmlDocument | XmlElement, localName: string, namespaceUri: string) {
  return [...parent.getElementsByTagNameNS(namespaceUri, localName)]
}

function childElements(parent: XmlDocument | XmlElement, localName: string, namespaceUri: string) {
  return [...Array.from(parent.childNodes)].filter((node): node is XmlElement => node.nodeType === node.ELEMENT_NODE &&
    (node as XmlElement).localName === localName && (node as XmlElement).namespaceURI === namespaceUri)
}

function requiredAttribute(element: XmlElement, name: string) {
  const value = element.getAttribute(name)
  if (!value) throw new Error(`XLSX 缺少属性：${name}`)
  return value
}

function optionalInteger(value: string | null) {
  if (value === null || value === '') return null
  if (!/^\d+$/.test(value)) throw new Error('XLSX 数值属性无效')
  return Number(value)
}

function relationshipTarget(base: string, target: string) {
  if (!target || /^[a-z]+:/i.test(target)) throw new Error('不支持外部 XLSX 关系')
  if (target.startsWith('/')) return target.slice(1)
  const current = base.split('/').slice(0, -1)
  for (const piece of target.split('/')) {
    if (!piece || piece === '.') continue
    if (piece === '..') current.pop()
    else current.push(piece)
  }
  return current.join('/')
}

function parseDateStyles(document: XmlDocument) {
  const customFormats = new Map<number, string>()
  for (const numFmt of elements(document, 'numFmt', spreadsheetNs)) {
    customFormats.set(Number(requiredAttribute(numFmt, 'numFmtId')), requiredAttribute(numFmt, 'formatCode'))
  }
  const cellXfs = elements(document, 'cellXfs', spreadsheetNs)[0]
  if (!cellXfs) throw new Error('XLSX 缺少 cellXfs')
  const styles = new Set<number>()
  childElements(cellXfs, 'xf', spreadsheetNs).forEach((xf, index) => {
    const formatId = Number(requiredAttribute(xf, 'numFmtId'))
    const formatCode = customFormats.get(formatId) ?? ''
    const scrubbed = formatCode.replace(/"[^"]*"/g, '').replace(/\[[^\]]*]/g, '')
    if (builtinDateFormats.has(formatId) || /[ymdhs]/i.test(scrubbed)) styles.add(index)
  })
  return styles
}

function excelSerialText(serial: number, date1904: boolean) {
  if (!Number.isFinite(serial) || serial < 0 || serial > 200_000) throw new Error('Excel 日期超出支持范围')
  let wholeDays = Math.floor(serial)
  let fraction = serial - wholeDays
  if (!date1904 && wholeDays >= 60) wholeDays--
  if (fraction < 0) fraction = 0
  let milliseconds = Math.round(fraction * 86_400_000)
  if (milliseconds >= 86_400_000) {
    wholeDays++
    milliseconds -= 86_400_000
  }
  const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 31)
  const date = new Date(base + wholeDays * 86_400_000 + milliseconds)
  const text = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')} ${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')}:${String(date.getUTCSeconds()).padStart(2, '0')}`
  return parseChinaTimestampText(text).occurredAtText
}

function parseSharedStrings(document: XmlDocument) {
  return elements(document, 'si', spreadsheetNs).map((item) => item.textContent ?? '')
}

function columnIndex(reference: string) {
  const match = /^([A-Z]+)\d+$/.exec(reference)
  if (!match) throw new Error('XLSX 单元格地址无效')
  let value = 0
  for (const char of match[1]) value = value * 26 + char.charCodeAt(0) - 64
  if (!Number.isSafeInteger(value) || value < 1 || value > 64) throw new Error('账单列数超出支持范围')
  return value - 1
}

function cellValue(cell: XmlElement, sharedStrings: readonly string[], dateStyles: ReadonlySet<number>, date1904: boolean) {
  if (childElements(cell, 'f', spreadsheetNs).length > 0) throw new Error('不支持包含公式的 XLSX 账单')
  const type = cell.getAttribute('t') ?? ''
  const styleIndex = optionalInteger(cell.getAttribute('s')) ?? -1
  const raw = childElements(cell, 'v', spreadsheetNs)[0]?.textContent ?? ''
  if (type === 's') {
    if (!/^\d+$/.test(raw)) throw new Error('XLSX shared string 引用无效')
    const index = Number(raw)
    if (!Number.isSafeInteger(index) || index < 0 || index >= sharedStrings.length) throw new Error('XLSX shared string 引用无效')
    return sharedStrings[index]
  }
  if (type === 'inlineStr') return childElements(cell, 'is', spreadsheetNs)[0]?.textContent ?? ''
  if (type === 'str') return raw
  if (!raw) return ''
  const numeric = Number(raw)
  return Number.isFinite(numeric) && dateStyles.has(styleIndex) ? excelSerialText(numeric, date1904) : raw
}

function parseRelationships(document: XmlDocument) {
  const relationships = new Map<string, { target: string; type: string; mode: string | null }>()
  for (const relationship of elements(document, 'Relationship', packageNs)) {
    relationships.set(requiredAttribute(relationship, 'Id'), {
      target: requiredAttribute(relationship, 'Target'),
      type: requiredAttribute(relationship, 'Type'),
      mode: relationship.getAttribute('TargetMode'),
    })
  }
  return relationships
}

function parseSheetRows(document: XmlDocument, sharedStrings: readonly string[], dateStyles: ReadonlySet<number>, date1904: boolean) {
  const rows = new Map<number, string[]>()
  let rowCount = 0
  let cellCount = 0
  for (const rowElement of elements(document, 'row', spreadsheetNs)) {
    rowCount++
    if (rowCount > 20_000) throw new Error('XLSX 行数超出支持范围')
    const rowNumber = Number(requiredAttribute(rowElement, 'r'))
    if (!Number.isSafeInteger(rowNumber) || rowNumber < 1) throw new Error('XLSX 行号无效')
    if (rows.has(rowNumber)) throw new Error('XLSX 包含重复行号')
    const row: string[] = []
    for (const cell of childElements(rowElement, 'c', spreadsheetNs)) {
      cellCount++
      if (cellCount > 200_000) throw new Error('XLSX 单元格数量超出支持范围')
      const reference = requiredAttribute(cell, 'r')
      const index = columnIndex(reference)
      if (Number(reference.replace(/^[A-Z]+/, '')) !== rowNumber) throw new Error('XLSX 单元格地址与行号不一致')
      if (Object.hasOwn(row, index)) throw new Error('XLSX 包含重复单元格')
      row[index] = cellValue(cell, sharedStrings, dateStyles, date1904)
    }
    rows.set(rowNumber, row)
  }
  return rows
}

export function parseXlsxRows(bytes: Uint8Array) {
  const entries = unzipEntries(bytes, workbookLimits)
  const contentTypes = parseXmlDocument(xmlText(entries.get('[Content_Types].xml') ?? (() => { throw new Error('缺少 XLSX 内容类型定义') })()), 'Types', 'http://schemas.openxmlformats.org/package/2006/content-types')
  const workbookDeclared = elements(contentTypes, 'Override', 'http://schemas.openxmlformats.org/package/2006/content-types')
    .some((element) => element.getAttribute('PartName') === '/xl/workbook.xml' &&
      element.getAttribute('ContentType') === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml')
  if (!workbookDeclared) throw new Error('不是支持的 XLSX 工作簿')
  const workbookXml = parseXmlDocument(xmlText(entries.get('xl/workbook.xml') ?? (() => { throw new Error('缺少 workbook.xml') })()), 'workbook', spreadsheetNs)
  const relsXml = parseXmlDocument(xmlText(entries.get('xl/_rels/workbook.xml.rels') ?? (() => { throw new Error('缺少 workbook.xml.rels') })()), 'Relationships', packageNs)
  const stylesXml = parseXmlDocument(xmlText(entries.get('xl/styles.xml') ?? (() => { throw new Error('缺少 styles.xml') })()), 'styleSheet', spreadsheetNs)
  const sharedXml = entries.get('xl/sharedStrings.xml')
  const sharedStrings = sharedXml ? parseSharedStrings(parseXmlDocument(xmlText(sharedXml), 'sst', spreadsheetNs)) : []
  const relationships = parseRelationships(relsXml)
  const firstSheet = elements(workbookXml, 'sheet', spreadsheetNs)[0]
  if (!firstSheet) throw new Error('XLSX 未找到工作表')
  const relationshipId = firstSheet.getAttributeNS(officeDocumentRelationships, 'id') ?? firstSheet.getAttribute('r:id')
  if (!relationshipId) throw new Error('XLSX 工作表关系缺失')
  const relationship = relationships.get(relationshipId)
  if (!relationship || relationship.mode || relationship.type !== `${officeDocumentRelationships}/worksheet`) {
    throw new Error('不支持的 XLSX 工作表关系')
  }
  const path = relationshipTarget('xl/workbook.xml', relationship.target)
  const sheetXml = parseXmlDocument(xmlText(entries.get(path) ?? (() => { throw new Error('XLSX 工作表内容缺失') })()), 'worksheet', spreadsheetNs)
  const workbookPr = elements(workbookXml, 'workbookPr', spreadsheetNs)[0]
  const date1904 = workbookPr?.getAttribute('date1904') === '1' || workbookPr?.getAttribute('date1904') === 'true'
  return parseSheetRows(sheetXml, sharedStrings, parseDateStyles(stylesXml), date1904)
}
