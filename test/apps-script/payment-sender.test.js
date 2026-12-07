/** @jest-environment node */
// detectPaymentService must accept only the exact sender domain or a subdomain.

const { loadCreateUser } = require('./harness')

function message(subject, sender) {
  return {
    getSubject: () => subject,
    getId: () => 'msg-1',
    getRawContent: () =>
      `Received: by mx.google.com\r\n` +
      (sender === null ? '' : `X-Original-Sender: ${sender}\r\n`) +
      `Subject: ${subject}\r\n\r\nbody`,
  }
}

const ATH = 'Ana Rivera te pagó $25.00'
const PAYPAL = 'Payment received from Ana Rivera'

describe('detectPaymentService sender check', () => {
  const { ctx } = loadCreateUser()
  const cases = [
    [ATH, 'info@notifications.evertecinc.com', 'ath_movil'],
    [ATH, 'info@evertecinc.com', 'ath_movil'],
    [ATH, 'ATH Movil <info@notifications.evertecinc.com>', 'ath_movil'],
    [ATH, 'INFO@EVERTECINC.COM', 'ath_movil'],
    [ATH, 'info@evertecinc.com.attacker.net', 'unknown'],
    [ATH, 'info@notevertecinc.com', 'unknown'],
    [ATH, 'evertecinc.com@attacker.net', 'unknown'],
    [ATH, null, 'unknown'],
    [PAYPAL, 'service@paypal.com', 'paypal'],
    [PAYPAL, 'service@paypal.com.attacker.net', 'unknown'],
    ['Notification of Donation Received', 'service@paypal.com', 'paypal_donation'],
    ['Notification of Donation Received', 'service@mypaypal.com', 'unknown'],
  ]

  it.each(cases)('%s from %s -> %s', (subject, sender, expected) => {
    expect(ctx.detectPaymentService(message(subject, sender))).toBe(expected)
  })
})
