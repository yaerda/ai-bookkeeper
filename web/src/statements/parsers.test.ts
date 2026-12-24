import { describe, expect, it } from 'vitest'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import type { LedgerCategory } from '../types'
import { parseStatementFile } from './adapters'
import { freezeSelection, materializeReviewRows } from './model'
import { parseXlsxRows } from './xlsx'

const gb18030AlipayBytes = new Uint8Array([35,32,203,181,195,247,10,189,187,210,215,202,177,188,228,44,189,187,210,215,183,214,192,224,44,189,187,210,215,182,212,183,189,44,182,212,183,189,213,203,186,197,44,201,204,198,183,203,181,195,247,44,202,213,47,214,167,44,189,240,182,238,44,202,213,47,184,182,191,238,183,189,202,189,44,189,187,210,215,215,180,204,172,44,189,187,210,215,182,169,181,165,186,197,44,201,204,188,210,182,169,181,165,186,197,44,177,184,215,162,44,10,50,48,50,54,45,48,57,45,48,49,32,48,56,58,51,48,58,48,48,44,178,205,210,251,44,209,249,192,253,201,204,187,167,44,122,104,102,117,64,101,120,97,109,112,108,101,44,209,221,202,190,201,204,198,183,44,214,167,179,246,44,49,50,46,51,48,44,187,168,223,194,44,189,187,210,215,185,216,177,213,44,65,76,73,45,48,48,49,44,77,45,48,48,49,44,186,172,197,163,10,50,48,50,54,45,48,57,45,48,50,32,48,57,58,49,53,58,48,48,44,203,181,195,247,44,209,249,192,253,201,204,187,167,44,122,104,102,117,64,101,120,97,109,112,108,101,44,209,221,202,190,201,204,198,183,44,178,187,188,198,202,213,214,167,44,49,50,46,51,48,44,187,168,223,194,44,205,203,191,238,179,201,185,166,44,65,76,73,45,48,48,50,44,77,45,48,48,49,44,205,203,191,238])

function workbookBytes(status = '已退款¥5.00', sharedStringIndex?: number) {
  const sheetRows = Array.from({ length: 17 }, (_, index) => `<row r="${index + 1}"><c r="A${index + 1}" t="inlineStr"><is><t>前言</t></is></c></row>`).join('')
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <sheetData>
        ${sheetRows}
        <row r="18">
          <c r="A18" t="inlineStr"><is><t>交易时间</t></is></c>
          <c r="B18" t="inlineStr"><is><t>交易类型</t></is></c>
          <c r="C18" t="inlineStr"><is><t>交易对方</t></is></c>
          <c r="D18" t="inlineStr"><is><t>商品</t></is></c>
          <c r="E18" t="inlineStr"><is><t>收/支</t></is></c>
          <c r="F18" t="inlineStr"><is><t>金额(元)</t></is></c>
          <c r="G18" t="inlineStr"><is><t>支付方式</t></is></c>
          <c r="H18" t="inlineStr"><is><t>当前状态</t></is></c>
          <c r="I18" t="inlineStr"><is><t>交易单号</t></is></c>
          <c r="J18" t="inlineStr"><is><t>商户单号</t></is></c>
          <c r="K18" t="inlineStr"><is><t>备注</t></is></c>
        </row>
        <row r="19">
          <c r="A19" s="1"><v>46266.40625</v></c>
          <c r="B19" ${sharedStringIndex === undefined ? 't="inlineStr"><is><t>扫码支付</t></is>' : `t="s"><v>${sharedStringIndex}</v>`}</c>
          <c r="C19" t="inlineStr"><is><t>样例商户</t></is></c>
          <c r="D19" t="inlineStr"><is><t>咖啡</t></is></c>
          <c r="E19" t="inlineStr"><is><t>支出</t></is></c>
          <c r="F19"><v>23.5</v></c>
          <c r="G19" t="inlineStr"><is><t>零钱</t></is></c>
          <c r="H19" t="inlineStr"><is><t>${status}</t></is></c>
          <c r="I19" t="inlineStr"><is><t>WX-001</t></is></c>
          <c r="J19" t="inlineStr"><is><t></t></is></c>
          <c r="K19" t="inlineStr"><is><t>需复核</t></is></c>
        </row>
      </sheetData>
    </worksheet>`
  return zipSync({
    '[Content_Types].xml': strToU8(`<?xml version="1.0" encoding="UTF-8"?>
      <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
        <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
        <Default Extension="xml" ContentType="application/xml"/>
        <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
        <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
        <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
      </Types>`),
    'xl/workbook.xml': strToU8(`<?xml version="1.0" encoding="UTF-8"?>
      <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
        xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <workbookPr date1904="0"/>
        <sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets>
      </workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8(`<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
      </Relationships>`),
    'xl/styles.xml': strToU8(`<?xml version="1.0" encoding="UTF-8"?>
      <styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd hh:mm:ss"/></numFmts>
        <fonts count="1"><font><sz val="11"/></font></fonts>
        <fills count="1"><fill><patternFill patternType="none"/></fill></fills>
        <borders count="1"><border/></borders>
        <cellStyleXfs count="1"><xf numFmtId="0"/></cellStyleXfs>
        <cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="164" applyNumberFormat="1"/></cellXfs>
      </styleSheet>`),
    'xl/worksheets/sheet1.xml': strToU8(xml),
    'xl/sharedStrings.xml': strToU8(`<?xml version="1.0" encoding="UTF-8"?>
      <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>扫码支付</t></si></sst>`),
  })
}

function changeWorkbookXml(path: string, transform: (xml: string) => string) {
  const entries = unzipSync(workbookBytes())
  entries[path] = strToU8(transform(strFromU8(entries[path])))
  return zipSync(entries)
}

describe('statement adapters', () => {
  it('parses alipay csv with gb18030 fallback, preamble detection, and explicit refund offsets', async () => {
    const parsed = await parseStatementFile(new File([gb18030AlipayBytes], 'alipay.csv', { type: 'text/csv' }), 'ledger-a')
    const sameFileOtherLedger = await parseStatementFile(new File([gb18030AlipayBytes], 'alipay.csv', { type: 'text/csv' }), 'ledger-b')
    const reExport = await parseStatementFile(new File([gb18030AlipayBytes, new Uint8Array([13, 10])], 'another.csv', { type: 'text/csv' }), 'ledger-a')
    expect(parsed.provider).toBe('ALIPAY')
    expect(parsed.rows).toHaveLength(2)
    expect(parsed.warnings.some((item) => item.includes('GB18030'))).toBe(true)
    expect(parsed.rows.map((row) => row.rowNumber)).toEqual([3, 4])
    expect(parsed.rows[0].anomalies.some((item) => item.code === 'CONFIRMED_REFUND_OFFSET')).toBe(true)
    expect(parsed.rows[1].anomalies.some((item) => item.code === 'CONFIRMED_REFUND_OFFSET')).toBe(true)
    expect(parsed.rows[0].syncId).not.toBe(sameFileOtherLedger.rows[0].syncId)
    expect(parsed.rows[0].syncId).toBe(reExport.rows[0].syncId)
  })

  it('parses wechat xlsx numeric excel timestamps and keeps refund rows reviewable', async () => {
    const bytes = workbookBytes()
    const workbookRows = parseXlsxRows(bytes)
    expect(workbookRows.get(19)?.[0]).toBe('2026-09-01 09:45:00')
    const parsed = await parseStatementFile(new File([bytes], 'wechat.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'ledger-a')
    expect(parsed.provider).toBe('WECHAT')
    expect(parsed.rows).toHaveLength(1)
    expect(parsed.rows[0].status).toBe('已退款¥5.00')
    expect(parsed.rows[0].anomalies.some((item) => item.code === 'PARTIAL_REFUND')).toBe(true)
    const ascii = await parseStatementFile(new File([workbookBytes('已退款(¥5.00)')], 'wechat.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'ledger-a')
    expect(ascii.rows[0].anomalies.some((item) => item.code === 'PARTIAL_REFUND')).toBe(true)
    await expect(parseStatementFile(new File([workbookBytes('已退款¥5.00', 9)], 'wechat.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'ledger-a')).rejects.toThrow('shared string')
  })

  it('maps a parsed WeChat red-packet income into the existing income category', async () => {
    const entries = unzipSync(workbookBytes('已存入零钱'))
    entries['xl/worksheets/sheet1.xml'] = strToU8(strFromU8(entries['xl/worksheets/sheet1.xml'])
      .replace('<t>扫码支付</t>', '<t>微信红包</t>').replace('<t>支出</t>', '<t>收入</t>'))
    const parsed = await parseStatementFile(new File([zipSync(entries)], 'wechat.xlsx'), 'ledger-a')
    const catalog: LedgerCategory[] = [
      { id: 42, name: '红包', type: 'INCOME', icon: 'gift', color: '#123456', sortOrder: 1, isSystem: true },
      { id: 43, name: '红包', type: 'EXPENSE', icon: 'tag', color: '#654321', sortOrder: 1, isSystem: false },
    ]
    const rows = materializeReviewRows(parsed, catalog, [], {})
    expect(rows[0]).toMatchObject({ sourceCategory: '微信红包', type: 'INCOME', categoryId: 42, selected: true, requiresReview: false })
    expect(freezeSelection(rows, catalog).transactions[0]).toMatchObject({ type: 'INCOME', categoryId: 42, categoryName: '红包', amount: 23.5, projectIds: [] })
  })

  it('also excludes confirmed zero-amount WeChat rows without removing them', async () => {
    const entries = unzipSync(workbookBytes('支付成功'))
    entries['xl/worksheets/sheet1.xml'] = strToU8(strFromU8(entries['xl/worksheets/sheet1.xml']).replace('<v>23.5</v>', '<v>0</v>'))
    const parsed = await parseStatementFile(new File([zipSync(entries)], 'wechat.xlsx'), 'ledger-a')
    expect(parsed.rows).toHaveLength(1)
    expect(parsed.rows[0]).toMatchObject({ amountMinor: 0n, direction: 'EXPENSE', status: '支付成功' })
    expect(parsed.rows[0].anomalies).toContainEqual(expect.objectContaining({ code: 'ZERO_AMOUNT', severity: 'excluded' }))
  })

  it('does not apply the Alipay auto-transfer description rule to WeChat rows', async () => {
    const entries = unzipSync(workbookBytes('支付成功'))
    entries['xl/worksheets/sheet1.xml'] = strToU8(strFromU8(entries['xl/worksheets/sheet1.xml']).replace('<t>咖啡</t>', '<t>余额宝-自动转入</t>'))
    const parsed = await parseStatementFile(new File([zipSync(entries)], 'wechat.xlsx'), 'ledger-a')
    expect(parsed.rows[0].description).toBe('余额宝-自动转入')
    expect(parsed.rows[0].anomalies.some((item) => item.code === 'YUEBAO_AUTO_TRANSFER')).toBe(false)
  })

  it.each(['支付失败', '已关闭', '正在处理中', ''])('requires review for unsupported WeChat status %s', async (status) => {
    const parsed = await parseStatementFile(new File([workbookBytes(status)], 'wechat.xlsx'), 'ledger-a')
    expect(parsed.rows[0].anomalies.some((item) => item.code === 'UNSETTLED_STATUS')).toBe(true)
  })

  it('keeps unlinked refund income unchecked even when the status is refund-success text', async () => {
    const entries = unzipSync(workbookBytes('退款成功'))
    entries['xl/worksheets/sheet1.xml'] = strToU8(strFromU8(entries['xl/worksheets/sheet1.xml']).replace('<t>支出</t>', '<t>收入</t>'))
    const parsed = await parseStatementFile(new File([zipSync(entries)], 'wechat.xlsx'), 'ledger-a')
    expect(parsed.rows[0].anomalies.some((item) => item.code === 'UNLINKED_REFUND')).toBe(true)
  })

  it.each([
    ['mismatched row', (xml: string) => xml.replace('r="A19"', 'r="A20"'), '行号不一致'],
    ['duplicate cell', (xml: string) => xml.replace('r="B19"', 'r="A19"'), '重复单元格'],
    ['unbounded column', (xml: string) => xml.replace('r="B19"', 'r="ZZZ19"'), '列数'],
    ['malformed XML', (xml: string) => xml.replace('</sheetData>', '</wrong>'), 'XML'],
  ])('rejects unsupported workbook structure: %s', (_name, change, message) => {
    expect(() => parseXlsxRows(changeWorkbookXml('xl/worksheets/sheet1.xml', change))).toThrow(message)
  })
})
