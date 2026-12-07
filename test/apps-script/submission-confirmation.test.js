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
const CONFIRM_HEADERS = [
  'confirm_status',
  'confirm_token_hash',
  'confirm_sent_at',
  'confirmed_at',
  'processed_at',
]
// The script runs in a vm context, so its Date is not the Date of this file.
function isDate(value) {
  return Object.prototype.toString.call(value) === '[object Date]'
}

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
    expect(sent[0].body).toContain('https://www.sociedadastronomia.com/membership/confirm#token=')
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

  it('counts a re-fired submit of the same row toward the limit', () => {
    // An edit of a form response fires onFormSubmit again on the same row.
    const { ctx, sent } = loadCreateUser()
    const wb = makeWorkbook({ raw: [rawRow()] })

    const statuses = [1, 2, 3, 4].map(() => submit(ctx, wb, 2).status)

    expect(statuses).toEqual(['PENDING', 'PENDING', 'PENDING', 'RATE_LIMITED'])
    expect(sent.filter((m) => m.to === 'ana@example.com')).toHaveLength(3)
  })

  it('counts the earlier sends of a re-fired row toward the new address', () => {
    const { ctx, sent } = loadCreateUser()
    const wb = makeWorkbook({ raw: [rawRow({ email: 'victim@example.com' })] })
    wb.raw.rows[0].push(...CONFIRM_HEADERS)

    submit(ctx, wb, 2)
    submit(ctx, wb, 2)
    wb.raw.rows[1][RAW_HEADERS.indexOf('E-mail')] = 'other@example.com'
    submit(ctx, wb, 2)
    wb.raw.rows[1][RAW_HEADERS.indexOf('E-mail')] = 'victim@example.com'

    expect(submit(ctx, wb, 2).status).toBe('PENDING')
    expect(submit(ctx, wb, 2).status).toBe('RATE_LIMITED')
    expect(sent.filter((m) => m.to === 'victim@example.com')).toHaveLength(3)
  })

  it('still sends the link when the send log cannot be written', () => {
    const { ctx, services, sent } = loadCreateUser()
    const props = services.propertiesService.getScriptProperties()
    services.propertiesService.getScriptProperties = () => ({
      ...props,
      setProperty: () => {
        throw new Error('property too large')
      },
    })
    const wb = makeWorkbook({ raw: [rawRow()] })

    expect(submit(ctx, wb, 2).status).toBe('PENDING')
    expect(sent.map((m) => m.to)).toEqual(['ana@example.com'])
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
    expect(sent[0].subject).toBe('Form submission confirmation flow failed')
    expect(sent[0].body).toContain('no confirmation status')
    expect(sent[0].body).not.toContain('stays PENDING')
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

function pendingWorkbook(ctx, rawOverrides = {}) {
  const wb = makeWorkbook({ raw: [rawRow(rawOverrides)] })
  return wb
}

function submitAndGetToken(loaded, wb, row = 2) {
  loaded.ctx.startSubmissionConfirmation(wb.spreadsheet, wb.raw, row)
  return tokenFrom(loaded.sent[loaded.sent.length - 1])
}

describe('getSubmission', () => {
  it('returns the data of a valid PENDING row and changes nothing', () => {
    const loaded = loadCreateUser()
    const wb = pendingWorkbook(loaded.ctx)
    const token = submitAndGetToken(loaded, wb)
    const before = JSON.stringify(wb.raw.rows)

    const result = loaded.ctx.getSubmission(wb.spreadsheet, token)

    expect(result).toEqual({
      status: 'pending',
      submission: {
        purpose: 'Nuevo miembro',
        firstName: 'Ana',
        initial: 'M',
        lastNames: 'Rivera Soto',
        phone: '787-555-0101',
        postalAddress: 'PO Box 1',
        town: 'Ponce',
        zipcode: '00716',
      },
    })
    expect(JSON.stringify(wb.raw.rows)).toBe(before)
  })

  it('returns not_found for an unknown or malformed token', () => {
    const loaded = loadCreateUser()
    const wb = pendingWorkbook(loaded.ctx)
    submitAndGetToken(loaded, wb)

    expect(loaded.ctx.getSubmission(wb.spreadsheet, 'A'.repeat(43))).toEqual({
      status: 'not_found',
    })
    expect(loaded.ctx.getSubmission(wb.spreadsheet, 'short')).toEqual({ status: 'not_found' })
    expect(loaded.ctx.getSubmission(wb.spreadsheet, undefined)).toEqual({ status: 'not_found' })
  })

  it('returns expired for a PENDING row older than 7 days, without a write', () => {
    const loaded = loadCreateUser()
    const wb = pendingWorkbook(loaded.ctx)
    const token = submitAndGetToken(loaded, wb)
    const sentAtCol = rawCol(wb.raw, 'confirm_sent_at')
    wb.raw.rows[1][sentAtCol] = new Date(Date.now() - 7 * DAY - 1000)

    expect(loaded.ctx.getSubmission(wb.spreadsheet, token)).toEqual({ status: 'expired' })
    expect(rawValue(wb.raw, 2, 'confirm_status')).toBe('PENDING')
  })
})

describe('confirmSubmission', () => {
  it('sets CONFIRMED, schedules the processing, and writes nothing to CLEAN', () => {
    const loaded = loadCreateUser()
    const wb = pendingWorkbook(loaded.ctx)
    const token = submitAndGetToken(loaded, wb)
    // The submit step also takes the lock. Count only the confirm call.
    loaded.lockService.getDocumentLock.mockClear()
    loaded.lock.releaseLock.mockClear()

    const result = loaded.ctx.confirmSubmission(wb.spreadsheet, token)

    expect(result).toEqual({ status: 'confirmed' })
    expect(rawValue(wb.raw, 2, 'confirm_status')).toBe('CONFIRMED')
    expect(rawValue(wb.raw, 2, 'confirmed_at')).not.toBe('')
    expect(rawValue(wb.raw, 2, 'processed_at')).toBeFalsy()
    expect(wb.clean.getLastRow()).toBe(1)
    expect(loaded.triggers.map((t) => [t.handler, t.afterMs])).toEqual([
      ['onConfirmedSubmissions', 1000],
    ])
    expect(loaded.lockService.getDocumentLock).toHaveBeenCalledTimes(1)
    expect(loaded.lockService.getScriptLock).not.toHaveBeenCalled()
    expect(loaded.lock.releaseLock).toHaveBeenCalledTimes(1)
  })

  it('does not schedule a second trigger while one is waiting', () => {
    const loaded = loadCreateUser()
    const wb = makeWorkbook({ raw: [rawRow(), rawRow({ email: 'bob@example.com' })] })
    const first = submitAndGetToken(loaded, wb, 2)
    const second = submitAndGetToken(loaded, wb, 3)

    loaded.ctx.confirmSubmission(wb.spreadsheet, first)
    loaded.ctx.confirmSubmission(wb.spreadsheet, second)

    expect(loaded.triggers).toHaveLength(1)
  })

  it('still returns confirmed when the trigger cannot be created', () => {
    const loaded = loadCreateUser()
    const wb = pendingWorkbook(loaded.ctx)
    const token = submitAndGetToken(loaded, wb)
    loaded.scriptApp.newTrigger.mockImplementation(() => {
      throw new Error('Too many triggers')
    })

    expect(loaded.ctx.confirmSubmission(wb.spreadsheet, token)).toEqual({ status: 'confirmed' })
    expect(rawValue(wb.raw, 2, 'confirm_status')).toBe('CONFIRMED')
    expect(loaded.logs.some((l) => l.includes('Too many triggers'))).toBe(true)
  })

  it('returns already_confirmed on a second click and changes nothing', () => {
    const loaded = loadCreateUser()
    const wb = pendingWorkbook(loaded.ctx)
    const token = submitAndGetToken(loaded, wb)
    loaded.ctx.confirmSubmission(wb.spreadsheet, token)
    loaded.ctx.processConfirmedSubmissions(wb.spreadsheet)
    wb.clean.rows[1][CLEAN_HEADERS.indexOf('Nombre')] = 'Edited by admin'

    expect(loaded.ctx.confirmSubmission(wb.spreadsheet, token)).toEqual({
      status: 'already_confirmed',
    })
    loaded.ctx.processConfirmedSubmissions(wb.spreadsheet)
    expect(wb.clean.rows[1][CLEAN_HEADERS.indexOf('Nombre')]).toBe('Edited by admin')
  })

  it('sets EXPIRED after 7 days and schedules nothing', () => {
    const loaded = loadCreateUser()
    const wb = pendingWorkbook(loaded.ctx)
    const token = submitAndGetToken(loaded, wb)
    wb.raw.rows[1][rawCol(wb.raw, 'confirm_sent_at')] = new Date(Date.now() - 8 * DAY)

    expect(loaded.ctx.confirmSubmission(wb.spreadsheet, token)).toEqual({ status: 'expired' })
    expect(rawValue(wb.raw, 2, 'confirm_status')).toBe('EXPIRED')
    expect(loaded.triggers).toHaveLength(0)
  })

  it('refuses a superseded link', () => {
    const loaded = loadCreateUser()
    const wb = makeWorkbook({ raw: [rawRow(), rawRow({ firstName: 'Ana Nueva' })] })
    const oldToken = submitAndGetToken(loaded, wb, 2)
    submitAndGetToken(loaded, wb, 3)

    expect(loaded.ctx.confirmSubmission(wb.spreadsheet, oldToken)).toEqual({ status: 'superseded' })
    expect(loaded.triggers).toHaveLength(0)
  })

  it('returns not_found for an unknown token and for a row with no confirm_status', () => {
    const loaded = loadCreateUser()
    const wb = makeWorkbook({ raw: [rawRow()] })
    loaded.ctx.ensureRawConfirmColumns(wb.raw)

    expect(loaded.ctx.confirmSubmission(wb.spreadsheet, 'B'.repeat(43))).toEqual({
      status: 'not_found',
    })
    expect(loaded.triggers).toHaveLength(0)
  })
})

describe('processConfirmedSubmissions', () => {
  it('writes CLEAN and sets processed_at for a confirmed row, under the lock', () => {
    const loaded = loadCreateUser()
    const wb = pendingWorkbook(loaded.ctx)
    const token = submitAndGetToken(loaded, wb)
    loaded.ctx.confirmSubmission(wb.spreadsheet, token)
    loaded.lockService.getDocumentLock.mockClear()
    loaded.lock.releaseLock.mockClear()

    expect(loaded.ctx.processConfirmedSubmissions(wb.spreadsheet)).toEqual({ processed: 1 })

    expect(wb.clean.getLastRow()).toBe(2)
    expect(wb.clean.rows[1][CLEAN_HEADERS.indexOf('E-mail')]).toBe('ana@example.com')
    expect(isDate(rawValue(wb.raw, 2, 'processed_at'))).toBe(true)
    expect(rawValue(wb.raw, 2, 'confirm_status')).toBe('CONFIRMED')
    expect(loaded.lockService.getDocumentLock).toHaveBeenCalledTimes(1)
    expect(loaded.lock.releaseLock).toHaveBeenCalledTimes(1)
  })

  it('skips rows that are not CONFIRMED or are already processed', () => {
    const loaded = loadCreateUser()
    const now = Date.now()
    const wb = makeWorkbook({
      raw: [
        [...rawRow({ email: 'pending@example.com' }), ...confirmedColumns('PENDING', now), ''],
        [...rawRow({ email: 'done@example.com' }), 'CONFIRMED', '', '', '', new Date(now)],
        [...rawRow({ email: 'old@example.com' }), '', '', '', '', ''],
      ],
    })
    wb.raw.rows[0].push(...CONFIRM_HEADERS)

    expect(loaded.ctx.processConfirmedSubmissions(wb.spreadsheet)).toEqual({ processed: 0 })
    expect(wb.clean.getLastRow()).toBe(1)
  })

  it('sets CONFIRMED_FAILED and emails the admins when the upsert fails', () => {
    const loaded = loadCreateUser()
    const wb = pendingWorkbook(loaded.ctx)
    const token = submitAndGetToken(loaded, wb)
    loaded.ctx.confirmSubmission(wb.spreadsheet, token)
    loaded.ctx.upsertToCleanSheet = () => ({ success: false, error: 'CLEAN sheet not found' })
    const sentBefore = loaded.sent.length

    loaded.ctx.processConfirmedSubmissions(wb.spreadsheet)

    expect(rawValue(wb.raw, 2, 'confirm_status')).toBe('CONFIRMED_FAILED')
    expect(loaded.sent.slice(sentBefore).map((m) => m.to)).toEqual(['admin@example.com'])
    expect(loaded.ctx.confirmSubmission(wb.spreadsheet, token)).toEqual({ status: 'error' })
  })

  it('sets processed_at and emails the admins when the payment rematch throws', () => {
    const loaded = loadCreateUser()
    const wb = pendingWorkbook(loaded.ctx)
    const token = submitAndGetToken(loaded, wb)
    loaded.ctx.confirmSubmission(wb.spreadsheet, token)
    loaded.ctx.rematchUnmatchedPayments = () => {
      throw new Error('PAYMENTS read failed')
    }
    const sentBefore = loaded.sent.length

    expect(loaded.ctx.processConfirmedSubmissions(wb.spreadsheet)).toEqual({ processed: 1 })
    expect(isDate(rawValue(wb.raw, 2, 'processed_at'))).toBe(true)
    expect(loaded.sent.slice(sentBefore).map((m) => m.to)).toEqual(['admin@example.com'])
  })
})

describe('handle_confirmedSubmissions', () => {
  it('deletes its trigger and processes the confirmed rows', () => {
    const loaded = loadCreateUser()
    const wb = pendingWorkbook(loaded.ctx)
    const token = submitAndGetToken(loaded, wb)
    loaded.ctx.confirmSubmission(wb.spreadsheet, token)
    loaded.services.spreadsheetApp.openById.mockReturnValue(wb.spreadsheet)

    loaded.ctx.handle_confirmedSubmissions(null, loaded.services)

    expect(loaded.triggers).toHaveLength(0)
    expect(wb.clean.getLastRow()).toBe(2)
    expect(loaded.services.spreadsheetApp.openById).toHaveBeenCalledWith('sheet-id')
  })

  it('emails the admins when the run throws', () => {
    const loaded = loadCreateUser()
    loaded.services.spreadsheetApp.openById.mockImplementation(() => {
      throw new Error('Spreadsheet unavailable')
    })

    loaded.ctx.handle_confirmedSubmissions(null, loaded.services)

    expect(loaded.sent.map((m) => m.to)).toEqual(['admin@example.com'])
    expect(loaded.sent[0].body).toContain('Spreadsheet unavailable')
  })
})

describe('daily payment scan safety net', () => {
  it('processes confirmed rows that the trigger missed', () => {
    const loaded = loadCreateUser()
    const wb = pendingWorkbook(loaded.ctx)
    const token = submitAndGetToken(loaded, wb)
    loaded.ctx.confirmSubmission(wb.spreadsheet, token)
    loaded.services.spreadsheetApp.openById.mockReturnValue(wb.spreadsheet)
    loaded.ctx.handleNewMemberships = jest.fn()

    loaded.ctx.handle_scheduledPaymentScan(null, loaded.services)

    expect(loaded.ctx.handleNewMemberships).toHaveBeenCalled()
    expect(wb.clean.getLastRow()).toBe(2)
  })
})

describe('doPost actions', () => {
  it('confirm_submission handler wraps the result in a JSON response', () => {
    const loaded = loadCreateUser()
    const wb = pendingWorkbook(loaded.ctx)
    const token = submitAndGetToken(loaded, wb)
    loaded.services.spreadsheetApp.openById.mockReturnValue(wb.spreadsheet)

    const output = loaded.ctx.handleConfirmSubmissionAction({ token }, loaded.services)

    expect(JSON.parse(output.content)).toEqual({ success: true, status: 'confirmed' })
    expect(loaded.services.spreadsheetApp.openById).toHaveBeenCalledWith('sheet-id')
  })

  it('get_submission handler wraps the result in a JSON response', () => {
    const loaded = loadCreateUser()
    const wb = pendingWorkbook(loaded.ctx)
    submitAndGetToken(loaded, wb)
    loaded.services.spreadsheetApp.openById.mockReturnValue(wb.spreadsheet)

    const output = loaded.ctx.handleGetSubmissionAction({ token: 'C'.repeat(43) }, loaded.services)

    expect(JSON.parse(output.content)).toEqual({ success: true, status: 'not_found' })
  })
})

describe('manual_reprocessRawSheet', () => {
  // The manual entry point uses the real Apps Script globals. Put fakes on the context.
  function useGlobals(loaded, wb) {
    const { ctx, services } = loaded
    ctx.WorkspaceDirectory = services.workspaceDirectory
    ctx.GmailApp = services.gmailApp
    ctx.DriveApp = services.driveApp
    ctx.Utilities = services.utilities
    ctx.DocumentApp = services.documentApp
    ctx.LockService = services.lockService
    ctx.ScriptApp = services.scriptApp
    ctx.SpreadsheetApp = { openById: () => wb.spreadsheet }
  }

  it('processes confirmed and blank-status rows and skips the other statuses', () => {
    const loaded = loadCreateUser()
    const now = Date.now()
    const wb = makeWorkbook({
      raw: [
        [...rawRow({ email: 'confirmed@example.com' }), ...confirmedColumns('CONFIRMED', now)],
        [...rawRow({ email: 'pending@example.com' }), ...confirmedColumns('PENDING', now)],
        [...rawRow({ email: 'old@example.com' }), '', '', '', ''],
        [...rawRow({ email: 'limited@example.com' }), ...confirmedColumns('RATE_LIMITED', now)],
        [...rawRow({ email: 'failed@example.com' }), ...confirmedColumns('CONFIRMED_FAILED', now)],
      ],
    })
    wb.raw.rows[0].push(...CONFIRM_HEADERS)
    useGlobals(loaded, wb)

    loaded.ctx.manual_reprocessRawSheet()

    const emails = wb.clean.rows.slice(1).map((r) => r[CLEAN_HEADERS.indexOf('E-mail')])
    expect(emails.sort()).toEqual([
      'confirmed@example.com',
      'failed@example.com',
      'old@example.com',
    ])
    expect(loaded.logs.some((l) => l.includes('skipped 2'))).toBe(true)
  })
})

describe('handle_onEditRAW', () => {
  function editWorkbook() {
    const wb = makeWorkbook({
      raw: [[...rawRow(), ...confirmedColumns('PENDING', Date.now())]],
    })
    wb.raw.rows[0].push(...CONFIRM_HEADERS)
    return wb
  }

  it('does not process the row when the edit covers only confirm columns', () => {
    const { ctx, services } = loadCreateUser()
    const wb = editWorkbook()
    const statusCol = rawCol(wb.raw, 'confirm_status') + 1
    wb.raw.rows[1][statusCol - 1] = 'SUPERSEDED'

    ctx.handle_onEditRAW({ source: wb.spreadsheet, range: wb.raw.getRange(2, statusCol) }, services)
    ctx.handle_onEditRAW(
      { source: wb.spreadsheet, range: wb.raw.getRange(2, statusCol, 1, 4) },
      services
    )

    expect(wb.clean.getLastRow()).toBe(1)
  })

  it('processes the row when the edit covers a data column', () => {
    const { ctx, services } = loadCreateUser()
    const wb = editWorkbook()
    const nameCol = RAW_HEADERS.indexOf('Nombre') + 1

    ctx.handle_onEditRAW({ source: wb.spreadsheet, range: wb.raw.getRange(2, nameCol) }, services)

    expect(wb.clean.getLastRow()).toBe(2)
  })
})

describe('confirmation lock fallback', () => {
  it('uses the script lock when there is no document lock', () => {
    const loaded = loadCreateUser()
    loaded.lockService.getDocumentLock.mockReturnValue(null)
    const wb = pendingWorkbook(loaded.ctx)

    const token = submitAndGetToken(loaded, wb)
    const result = loaded.ctx.confirmSubmission(wb.spreadsheet, token)

    expect(result).toEqual({ status: 'confirmed' })
    expect(loaded.lockService.getScriptLock).toHaveBeenCalledTimes(2)
    expect(loaded.lock.waitLock).toHaveBeenCalledTimes(2)
    expect(loaded.lock.releaseLock).toHaveBeenCalledTimes(2)
    expect(loaded.logs.filter((l) => l.includes('script lock')).length).toBe(2)
  })

  it('throws when there is no lock at all', () => {
    const loaded = loadCreateUser()
    loaded.lockService.getDocumentLock.mockReturnValue(null)
    loaded.lockService.getScriptLock.mockReturnValue(null)
    const wb = pendingWorkbook(loaded.ctx)

    expect(() => submit(loaded.ctx, wb, 2)).toThrow(
      'No lock available for the submission confirmation'
    )
  })
})

module.exports = { tokenFrom, rawValue, confirmedColumns, CONFIRM_HEADERS, CLEAN_HEADERS }
