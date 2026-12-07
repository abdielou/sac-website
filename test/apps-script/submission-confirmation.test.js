// test/apps-script/submission-confirmation.test.js
/** @jest-environment node */
// Submit flow, get_submission, and confirm_submission.

const { loadCreateUser, makeWorkbook, rawRow, RAW_HEADERS, CLEAN_HEADERS } = require('./harness')

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

function rawCol(sheet, name) {
  return sheet.rows[0].indexOf(name)
}
function rawValue(sheet, row, name) {
  return sheet.rows[row - 1][rawCol(sheet, name)]
}
function tokenFrom(sentEmail) {
  const match = /#token=([A-Za-z0-9_-]{43})/.exec(sentEmail.body)
  return match ? match[1] : null
}
// A RAW row that already went through the submit flow.
function confirmedColumns(status, sentAtMs, hash = '') {
  return [status, hash, sentAtMs ? new Date(sentAtMs) : '', '']
}
const CONFIRM_HEADERS = ['confirm_status', 'confirm_token_hash', 'confirm_sent_at', 'confirmed_at']

function submit(ctx, wb, row) {
  return ctx.startSubmissionConfirmation(wb.spreadsheet, wb.raw, row)
}

describe('startSubmissionConfirmation', () => {
  it('sets PENDING, stores a hash, and emails a link to the form address', () => {
    const { ctx, sent } = loadCreateUser()
    const wb = makeWorkbook({ raw: [rawRow({ email: ' Ana@Example.com ' })] })

    const result = submit(ctx, wb, 2)

    expect(result.status).toBe('PENDING')
    expect(wb.raw.rows[0].slice(RAW_HEADERS.length)).toEqual(CONFIRM_HEADERS)
    expect(rawValue(wb.raw, 2, 'confirm_status')).toBe('PENDING')
    expect(sent).toHaveLength(1)
    expect(sent[0].to).toBe('ana@example.com')
    const token = tokenFrom(sent[0])
    expect(token).toHaveLength(43)
    const storedHash = rawValue(wb.raw, 2, 'confirm_token_hash')
    expect(storedHash).toMatch(/^[0-9a-f]{64}$/)
    expect(storedHash).toBe(ctx.hashConfirmToken(token))
    expect(JSON.stringify(wb.raw.rows)).not.toContain(token)
    expect(wb.clean.getLastRow()).toBe(1)
  })

  it('puts no form value into the confirmation email', () => {
    const { ctx, sent } = loadCreateUser()
    const wb = makeWorkbook({
      raw: [
        rawRow({
          firstName: 'Visit evil.example',
          lastNames: 'Phish Link',
          address: 'http://evil.example',
          town: 'Evilville',
        }),
      ],
    })

    submit(ctx, wb, 2)

    const text = sent[0].subject + sent[0].body
    for (const value of ['evil.example', 'Phish', 'Evilville', 'ana@example.com', '555-0101']) {
      expect(text).not.toContain(value)
    }
    expect(sent[0].body).toContain('https://sociedadastronomia.com/membership/confirm#token=')
    expect(sent[0].body).toContain('Si no enviaste este formulario, ignora este mensaje.')
  })

  it('sets INVALID, emails the admins, and sends no link when the phone is invalid', () => {
    const { ctx, sent } = loadCreateUser()
    const wb = makeWorkbook({ raw: [rawRow({ phone: '12' })] })

    expect(submit(ctx, wb, 2).status).toBe('INVALID')

    expect(rawValue(wb.raw, 2, 'confirm_status')).toBe('INVALID')
    expect(sent).toHaveLength(1)
    expect(sent[0].to).toBe('admin@example.com')
  })

  it('sets older PENDING rows with the same email to SUPERSEDED', () => {
    const { ctx } = loadCreateUser()
    const wb = makeWorkbook({
      raw: [
        rawRow({ email: 'ana@example.com' }),
        rawRow({ email: 'ANA@example.com' }),
        rawRow({ email: 'bob@example.com' }),
      ],
    })
    submit(ctx, wb, 2)
    submit(ctx, wb, 4)

    submit(ctx, wb, 3)

    expect(rawValue(wb.raw, 2, 'confirm_status')).toBe('SUPERSEDED')
    expect(rawValue(wb.raw, 3, 'confirm_status')).toBe('PENDING')
    expect(rawValue(wb.raw, 4, 'confirm_status')).toBe('PENDING')
  })

  it('sets RATE_LIMITED on the fourth email to one address in 24 hours', () => {
    const { ctx, sent } = loadCreateUser()
    const now = Date.now()
    const recent = (status) => [...rawRow(), ...confirmedColumns(status, now - HOUR)]
    const wb = makeWorkbook({
      raw: [recent('SUPERSEDED'), recent('SUPERSEDED'), recent('PENDING'), rawRow()],
    })
    wb.raw.rows[0].push(...CONFIRM_HEADERS)

    expect(submit(ctx, wb, 5).status).toBe('RATE_LIMITED')

    expect(rawValue(wb.raw, 5, 'confirm_status')).toBe('RATE_LIMITED')
    expect(rawValue(wb.raw, 4, 'confirm_status')).toBe('PENDING')
    expect(sent).toHaveLength(0)
  })

  it('ignores emails older than 24 hours for the limit', () => {
    const { ctx } = loadCreateUser()
    const old = [...rawRow(), ...confirmedColumns('EXPIRED', Date.now() - 2 * DAY)]
    const wb = makeWorkbook({ raw: [old, old, old, rawRow()] })
    wb.raw.rows[0].push(...CONFIRM_HEADERS)

    expect(submit(ctx, wb, 5).status).toBe('PENDING')
  })

  it('sets RATE_LIMITED over the global limit and emails the admins once', () => {
    const { ctx, sent } = loadCreateUser()
    const now = Date.now()
    const others = Array.from({ length: 50 }, (_, i) => [
      ...rawRow({ email: `p${i}@example.com` }),
      ...confirmedColumns('PENDING', now - HOUR),
    ])
    const wb = makeWorkbook({ raw: [...others, rawRow(), rawRow({ email: 'zed@example.com' })] })
    wb.raw.rows[0].push(...CONFIRM_HEADERS)

    expect(submit(ctx, wb, 52).status).toBe('RATE_LIMITED')
    expect(submit(ctx, wb, 53).status).toBe('RATE_LIMITED')

    expect(sent).toHaveLength(1)
    expect(sent[0].to).toBe('admin@example.com')
    expect(sent[0].subject).toContain('limit')
  })

  it('keeps PENDING and emails the admins when the confirmation email fails', () => {
    const { ctx, services, sent } = loadCreateUser()
    services.gmailApp.sendEmail.mockImplementationOnce(() => {
      throw new Error('quota')
    })
    const wb = makeWorkbook({ raw: [rawRow()] })

    expect(submit(ctx, wb, 2).status).toBe('PENDING')

    expect(rawValue(wb.raw, 2, 'confirm_status')).toBe('PENDING')
    expect(sent).toHaveLength(1)
    expect(sent[0].to).toBe('admin@example.com')
  })
})

describe('startSubmissionConfirmation lock', () => {
  it('takes the document lock and releases it', () => {
    const { ctx, lock, lockService } = loadCreateUser()
    const wb = makeWorkbook({ raw: [rawRow()] })

    submit(ctx, wb, 2)

    expect(lockService.getDocumentLock).toHaveBeenCalled()
    expect(lockService.getScriptLock).not.toHaveBeenCalled()
    expect(lock.waitLock).toHaveBeenCalledWith(30000)
    expect(lock.releaseLock).toHaveBeenCalledTimes(1)
  })

  it('releases the lock when an inner step throws', () => {
    const { ctx, lock } = loadCreateUser()
    const wb = makeWorkbook({ raw: [rawRow()] })
    wb.raw.getDataRange = () => {
      throw new Error('boom')
    }

    expect(() => submit(ctx, wb, 2)).toThrow('boom')
    expect(lock.releaseLock).toHaveBeenCalledTimes(1)
  })
})

describe('handle_formIsSubmitted', () => {
  it('emails the admins when the submit flow throws', () => {
    const { ctx, services, lock, sent } = loadCreateUser()
    lock.waitLock.mockImplementation(() => {
      throw new Error('lock timeout')
    })
    const wb = makeWorkbook({ raw: [rawRow()] })

    expect(() =>
      ctx.handle_formIsSubmitted(
        { source: wb.spreadsheet, range: wb.raw.getRange(2, 1, 1, RAW_HEADERS.length) },
        services
      )
    ).not.toThrow()

    expect(sent).toHaveLength(1)
    expect(sent[0].to).toBe('admin@example.com')
    expect(sent[0].body).toContain('lock timeout')
  })

  it('starts the confirmation and writes nothing to CLEAN', () => {
    const { ctx, services, sent } = loadCreateUser()
    const wb = makeWorkbook({ raw: [rawRow()] })

    ctx.handle_formIsSubmitted(
      { source: wb.spreadsheet, range: wb.raw.getRange(2, 1, 1, RAW_HEADERS.length) },
      services
    )

    expect(rawValue(wb.raw, 2, 'confirm_status')).toBe('PENDING')
    expect(wb.clean.getLastRow()).toBe(1)
    expect(sent[0].to).toBe('ana@example.com')
  })
})

module.exports = { tokenFrom, rawValue, confirmedColumns, CONFIRM_HEADERS, CLEAN_HEADERS }
