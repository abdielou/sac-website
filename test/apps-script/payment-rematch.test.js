// test/apps-script/payment-rematch.test.js
/** @jest-environment node */
// Payments that arrived before the confirmation are matched after it.

const {
  loadCreateUser,
  makeWorkbook,
  rawRow,
  CLEAN_HEADERS,
  PAYMENTS_HEADERS,
} = require('./harness')

const STATUS = PAYMENTS_HEADERS.indexOf('match_status')

function payment({ amount = 25, phone = '', email = '', status = 'UNMATCHED_NO_USER', id }) {
  return [new Date('2026-12-01T10:00:00Z'), amount, 'Payer', phone, email, id, status]
}

function cleanRow(overrides = {}, extra = ['VALID', '', '']) {
  return [...rawRow(overrides), ...extra]
}

function setup({ clean, payments }) {
  const loaded = loadCreateUser()
  const wb = makeWorkbook({ clean, payments })
  loaded.ctx.handlePaymentRecorded = jest.fn()
  return { ...loaded, wb }
}

describe('rematchUnmatchedPayments', () => {
  it('matches an unmatched membership payment by email and runs the cascade', () => {
    const { ctx, wb } = setup({
      clean: [cleanRow({ email: 'ana@example.com' })],
      payments: [payment({ email: 'Ana@Example.com', id: 'm1' })],
    })

    expect(ctx.rematchUnmatchedPayments(wb.spreadsheet, 2)).toEqual({ matched: 1 })

    expect(wb.payments.rows[1][STATUS]).toBe('MATCHED_MEMBERSHIP_PAYMENT')
    expect(ctx.handlePaymentRecorded).toHaveBeenCalledWith(wb.payments, wb.clean, 2)
    expect(wb.payments.getLastRow()).toBe(2)
  })

  it('matches by phone when the payment email matches no CLEAN row', () => {
    const { ctx, wb } = setup({
      clean: [cleanRow({ email: 'ana@example.com', phone: '(787) 555-0101' })],
      payments: [payment({ email: 'other@example.com', phone: '7875550101', id: 'm1' })],
    })

    expect(ctx.rematchUnmatchedPayments(wb.spreadsheet, 2)).toEqual({ matched: 1 })
    expect(wb.payments.rows[1][STATUS]).toBe('MATCHED_MEMBERSHIP_PAYMENT')
  })

  it('does not match by phone when the payment email belongs to another CLEAN row', () => {
    const { ctx, wb } = setup({
      clean: [
        cleanRow({ email: 'ana@example.com', phone: '7875550101' }),
        cleanRow({ email: 'bob@example.com', phone: '7875550199' }),
      ],
      payments: [payment({ email: 'bob@example.com', phone: '7875550101', id: 'm1' })],
    })

    expect(ctx.rematchUnmatchedPayments(wb.spreadsheet, 2)).toEqual({ matched: 0 })
    expect(wb.payments.rows[1][STATUS]).toBe('UNMATCHED_NO_USER')
  })

  it('marks a second payment and a non-fee payment as other, without the cascade', () => {
    const { ctx, wb } = setup({
      clean: [cleanRow({ email: 'ana@example.com' })],
      payments: [
        payment({ email: 'ana@example.com', id: 'm1' }),
        payment({ email: 'ana@example.com', id: 'm2' }),
        payment({ email: 'ana@example.com', amount: 10, id: 'd1' }),
      ],
    })
    // The cascade writes created_at. Simulate it.
    ctx.handlePaymentRecorded = jest.fn(() => {
      wb.clean.rows[1][CLEAN_HEADERS.indexOf('created_at')] = new Date()
    })

    expect(ctx.rematchUnmatchedPayments(wb.spreadsheet, 2)).toEqual({ matched: 3 })

    expect(wb.payments.rows.slice(1).map((r) => r[STATUS])).toEqual([
      'MATCHED_MEMBERSHIP_PAYMENT',
      'MATCHED_OTHER_PAYMENT',
      'MATCHED_OTHER_PAYMENT',
    ])
    expect(ctx.handlePaymentRecorded).toHaveBeenCalledTimes(1)
  })

  it('ignores payments that are not UNMATCHED_NO_USER', () => {
    const { ctx, wb } = setup({
      clean: [cleanRow({ email: 'ana@example.com' })],
      payments: [payment({ email: 'ana@example.com', status: 'MATCHED_OTHER_PAYMENT', id: 'x' })],
    })

    expect(ctx.rematchUnmatchedPayments(wb.spreadsheet, 2)).toEqual({ matched: 0 })
    expect(ctx.handlePaymentRecorded).not.toHaveBeenCalled()
  })
})

describe('confirmation runs the rematch', () => {
  it('a payment made before the confirmation is matched by the confirmation', () => {
    const loaded = loadCreateUser()
    const wb = makeWorkbook({
      raw: [rawRow({ email: 'ana@example.com' })],
      payments: [payment({ email: 'ana@example.com', id: 'm1' })],
    })
    loaded.ctx.handlePaymentRecorded = jest.fn()
    loaded.ctx.startSubmissionConfirmation(wb.spreadsheet, wb.raw, 2)
    const token = /#token=([A-Za-z0-9_-]{43})/.exec(loaded.sent[0].body)[1]

    expect(loaded.ctx.confirmSubmission(wb.spreadsheet, token)).toEqual({ status: 'confirmed' })
    expect(wb.payments.rows[1][STATUS]).toBe('UNMATCHED_NO_USER')
    loaded.ctx.processConfirmedSubmissions(wb.spreadsheet)

    expect(wb.payments.rows[1][STATUS]).toBe('MATCHED_MEMBERSHIP_PAYMENT')
    expect(loaded.ctx.handlePaymentRecorded).toHaveBeenCalledWith(wb.payments, wb.clean, 2)
  })
})

describe('rematchUnmatchedPayments performance', () => {
  it('reads CLEAN once, whatever the number of unmatched payments', () => {
    const { ctx, wb } = setup({
      clean: [cleanRow({ email: 'ana@example.com' })],
      payments: Array.from({ length: 20 }, (_, i) =>
        payment({ email: `other${i}@example.com`, phone: `78755500${10 + i}`, id: `p${i}` })
      ),
    })
    const read = jest.spyOn(wb.clean, 'getDataRange')

    expect(ctx.rematchUnmatchedPayments(wb.spreadsheet, 2)).toEqual({ matched: 0 })
    expect(read).toHaveBeenCalledTimes(1)
  })
})

describe('rematchUnmatchedPayments guards', () => {
  it.each([[undefined], [null], [0], [1], ['2'], [NaN]])(
    'returns matched 0 for cleanRow %p',
    (row) => {
      const { ctx, wb } = setup({
        clean: [cleanRow({ email: 'ana@example.com' })],
        payments: [payment({ email: 'ana@example.com', id: 'm1' })],
      })

      expect(ctx.rematchUnmatchedPayments(wb.spreadsheet, row)).toEqual({ matched: 0 })
      expect(wb.payments.rows[1][STATUS]).toBe('UNMATCHED_NO_USER')
      expect(ctx.handlePaymentRecorded).not.toHaveBeenCalled()
    }
  )
})

describe('rematch agrees with the payment scan row lookup', () => {
  it('leaves a payment unmatched when an earlier CLEAN row has the same phone', () => {
    const { ctx, wb } = setup({
      clean: [
        cleanRow({ email: 'first@example.com', phone: '7875550101' }),
        cleanRow({ email: 'ana@example.com', phone: '7875550101' }),
      ],
      payments: [payment({ email: 'other@example.com', phone: '7875550101', id: 'm1' })],
    })

    expect(ctx.rematchUnmatchedPayments(wb.spreadsheet, 3)).toEqual({ matched: 0 })
    expect(wb.payments.rows[1][STATUS]).toBe('UNMATCHED_NO_USER')
    expect(ctx.handlePaymentRecorded).not.toHaveBeenCalled()
  })

  it('matches the row the scan lookup resolves, and passes the payment row to the cascade', () => {
    const { ctx, wb } = setup({
      clean: [
        cleanRow({ email: 'first@example.com', phone: '7875550101' }),
        cleanRow({ email: 'ana@example.com', phone: '7875550102' }),
      ],
      payments: [payment({ email: 'ana@example.com', phone: '7875550101', id: 'm1' })],
    })
    const scanRow = ctx.findMatchingEmailRow(
      wb.clean,
      CLEAN_HEADERS.indexOf('E-mail'),
      'ana@example.com'
    )

    expect(scanRow).toBe(3)
    expect(ctx.rematchUnmatchedPayments(wb.spreadsheet, 2)).toEqual({ matched: 0 })
    expect(ctx.handlePaymentRecorded).not.toHaveBeenCalled()
    expect(ctx.rematchUnmatchedPayments(wb.spreadsheet, scanRow)).toEqual({ matched: 1 })
    expect(ctx.handlePaymentRecorded).toHaveBeenCalledWith(wb.payments, wb.clean, 2)
  })
})
