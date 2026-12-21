import { describe, test, expect } from 'bun:test'
import {
  csvNumber,
  csvText,
  isoUtc,
  requestLogCsvHeader,
  requestLogCsvLine,
  requestLogExportFilename,
} from './requestLogCsv.ts'

describe('csvText', () => {
  test('leaves plain text unquoted', () => {
    expect(csvText('gpt-4o')).toBe('gpt-4o')
    expect(csvText('')).toBe('')
  })

  test('quotes fields with comma, quote, CR or LF and doubles quotes', () => {
    expect(csvText('a,b')).toBe('"a,b"')
    expect(csvText('say "hi"')).toBe('"say ""hi"""')
    expect(csvText('line1\nline2')).toBe('"line1\nline2"')
    expect(csvText('a\rb')).toBe('"a\rb"')
  })

  test('neutralises spreadsheet formula triggers', () => {
    expect(csvText('=HYPERLINK("http://x")')).toBe(`"'=HYPERLINK(""http://x"")"`)
    expect(csvText('+1')).toBe("'+1")
    expect(csvText('-2+3')).toBe("'-2+3")
    expect(csvText('@SUM(A1)')).toBe("'@SUM(A1)")
    expect(csvText('\tcmd')).toBe("'\tcmd")
    expect(csvText('\rcmd')).toBe(`"'\rcmd"`)
  })

  test('does not touch triggers that are not the first character', () => {
    expect(csvText('a=b')).toBe('a=b')
    expect(csvText('claude-3-5')).toBe('claude-3-5')
  })
})

describe('csvNumber', () => {
  test('prints numbers unquoted, never in exponent form', () => {
    expect(csvNumber(200)).toBe('200')
    expect(csvNumber(0.001068)).toBe('0.001068')
    expect(csvNumber(1.5e-7)).toBe('0.00000015')
    expect(csvNumber(-2.5e-8)).toBe('-0.000000025')
    expect(csvNumber(1e-7)).toBe('0.0000001')
    expect(csvNumber(1.23e21)).toBe('1230000000000000000000')
    expect(csvNumber(Number.NaN)).toBe('')
  })
})

describe('isoUtc', () => {
  test('converts ClickHouse UTC DateTime64 to ISO 8601', () => {
    expect(isoUtc('2026-12-02 19:08:20.700')).toBe('2026-12-02T19:08:20.700Z')
    expect(isoUtc('2026-12-02 19:08:20')).toBe('2026-12-02T19:08:20Z')
    expect(isoUtc('2026-12-02T19:08:20.700Z')).toBe('2026-12-02T19:08:20.700Z')
  })
})

describe('request log rows', () => {
  test('header keeps the Requests page column order with CRLF', () => {
    expect(requestLogCsvHeader()).toBe(
      'time_utc,request_id,provider,model,status,tokens_in,tokens_out,latency_ms,cost_usd,env,feature,customer\r\n',
    )
  })

  test('formats a row with escaping and neutralised caller-controlled tags', () => {
    const line = requestLogCsvLine({
      requestId: 'req_1',
      provider: 'openai',
      model: '=cmd',
      tokensIn: 10,
      tokensOut: 5,
      costUsd: 0.0012,
      latencyMs: 300,
      statusCode: 429,
      envTag: '+prod',
      featureTag: 'chat, "beta"',
      userIdTag: '@acme',
      createdAt: '2026-12-02 19:08:20.700',
    })
    expect(line).toBe(
      `2026-12-02T19:08:20.700Z,req_1,openai,'=cmd,429,10,5,300,0.0012,'+prod,"chat, ""beta""",'@acme\r\n`,
    )
  })
})

describe('requestLogExportFilename', () => {
  test('includes the range and the UTC export date', () => {
    expect(requestLogExportFilename(30, new Date('2026-12-03T23:30:00Z'))).toBe(
      'tokenlens-requests-30d-2026-12-03.csv',
    )
  })
})
