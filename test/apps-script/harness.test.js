// test/apps-script/harness.test.js
/** @jest-environment node */
// Characterization tests: the current RAW -> CLEAN processing, run through the harness.

const { loadCreateUser, makeWorkbook, rawRow, CLEAN_HEADERS } = require('./harness')

const col = (name) => CLEAN_HEADERS.indexOf(name)

function eventFor(spreadsheet, sheet, row) {
  return { source: spreadsheet, range: sheet.getRange(row, 1, 1, sheet.getLastColumn()) }
}

describe('handleFormSubmission (current behavior)', () => {
  it('inserts a valid submission into CLEAN with data_status VALID', () => {
    const { ctx } = loadCreateUser()
    const wb = makeWorkbook({ raw: [rawRow({ email: 'Ana@Example.com' })] })

    ctx.handleFormSubmission(eventFor(wb.spreadsheet, wb.raw, 2))

    expect(wb.clean.getLastRow()).toBe(2)
    const row = wb.clean.rows[1]
    expect(row[col('E-mail')]).toBe('ana@example.com')
    expect(row[col('data_status')]).toBe('VALID')
  })

  it('merges into the existing CLEAN row with the same email', () => {
    const { ctx } = loadCreateUser()
    const wb = makeWorkbook({
      raw: [rawRow({ firstName: 'Mallory' })],
      clean: [[...rawRow(), 'VALID', '', 'ana.rivera@sociedadastronomia.com']],
    })

    ctx.handleFormSubmission(eventFor(wb.spreadsheet, wb.raw, 2))

    expect(wb.clean.getLastRow()).toBe(2)
    expect(wb.clean.rows[1][col('Nombre')]).toBe('Mallory')
    expect(wb.clean.rows[1][col('sac_email')]).toBe('ana.rivera@sociedadastronomia.com')
  })

  it('emails the admins and writes nothing when the phone is invalid', () => {
    const { ctx, sent } = loadCreateUser()
    const wb = makeWorkbook({ raw: [rawRow({ phone: '12' })] })

    ctx.handleFormSubmission(eventFor(wb.spreadsheet, wb.raw, 2))

    expect(wb.clean.getLastRow()).toBe(1)
    expect(sent).toHaveLength(1)
    expect(sent[0].to).toBe('admin@example.com')
  })
})
