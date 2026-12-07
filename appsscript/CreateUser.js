const MAINTENANCE_MODE = false
const SEND_PROFILE_SETUP_NUDGE = false // Set to false to disable the profile photo upload reminder email

// #region Testing Entry Points
const TEST_ENTRY_ROWS = {
  RAW: 2,
  CLEAN: 2,
  PAYMENTS: 2,
}

function buildMockEventForRow(sheetName, row) {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet()
  const sheet = spreadsheet.getSheetByName(sheetName)

  if (!sheet) {
    throw new Error(`Test sheet ${sheetName} not found`)
  }

  const lastColumn = Math.max(1, sheet.getLastColumn())
  const range = sheet.getRange(row, 1, 1, lastColumn)

  return {
    spreadsheet,
    sheet,
    event: {
      source: spreadsheet,
      range,
    },
  }
}

function test_formIsSubmitted() {
  const { event } = buildMockEventForRow('RAW', TEST_ENTRY_ROWS.RAW)
  handle_formIsSubmitted(event, getMockServices())
}

function test_userEditsRAW() {
  const { event } = buildMockEventForRow('RAW', TEST_ENTRY_ROWS.RAW)
  handle_sheetIsEdited(event, getMockServices())
}

function test_userEditsCLEAN() {
  const { event } = buildMockEventForRow('CLEAN', TEST_ENTRY_ROWS.CLEAN)
  handle_sheetIsEdited(event, getMockServices())
}

function test_userEditsPAYMENTS() {
  const { event } = buildMockEventForRow('PAYMENTS', TEST_ENTRY_ROWS.PAYMENTS)
  handle_sheetIsEdited(event, getMockServices())
}

function test_paymentScanRuns() {
  handle_scheduledPaymentScan(null, getMockServices())
}

function getMockServices() {
  const mockUser = {
    primaryEmail: 'test@example.com',
    name: { familyName: 'Doe', givenName: 'John' },
    emails: [{ address: 'test@example.com', type: 'home' }],
    phones: [{ value: '1234567890', type: 'mobile', primary: true }],
    recoveryEmail: 'test@example.com',
    password: 'password123',
  }
  const mockBody = `
  <div>
    <p><b>Amount:</b> $25.00</p>
    <p><b>From:</b> John Doe-(123) 456-7890</p>
    <p><b>Email:</b> john.a.doe@example.com</p>
    <p><b>Date:</b> May/25/2025, 01:47:24 PM</p>
    <p><b>Message:</b> Thank you for your payment!</p>
    <b>Mock Business Team</b><br />
    Copyright © 2025 Mock Provider, LLC. All rights reserved
  </div>`

  return {
    workspaceDirectory: {
      Users: {
        insert: (user) => {
          logger.log(`Inserted user ${user.primaryEmail}`)
          return {
            ...mockUser,
            primaryEmail: user.primaryEmail,
          }
        },
        get: (email) => {
          if (mockUser.primaryEmail === email) {
            return {
              ...mockUser,
              primaryEmail: email,
            }
          }
          throw new Error('Resource Not Found')
        },
      },
      Members: {
        insert: (member) => {
          logger.log(`Inserted member ${member.email}`)
          return {
            ...mockUser,
            email: member.email,
          }
        },
      },
    },
    gmailApp: {
      // sendEmail: (email, subject, body, options) => {
      //   // Use real Gmail service for sending emails
      //   return GmailApp.sendEmail(email, subject, body, options)
      // },
      sendEmail: (email, subject, body, options) =>
        logger.log(`Sent email: ${email} ${subject} ${body}`),
      search: (query) => {
        logger.log(`Mock search called with query: ${query}`)
        const mockThread = {
          getMessages: () => [
            {
              getFrom: () => EMAIL_FILTER_SENDER,
              getTo: () => EMAIL_FILTER_RECEIVER,
              getSubject: () => 'Mock Subject paid',
              getDate: () => new Date(),
              getId: () => 'mock-msg-1',
              getBody: () => mockBody,
              getRawContent: () =>
                `Original-Sender: mock-original@example.com\r\nReturn-Path: <mock-return@example.com>`,
            },
          ],
        }
        return [mockThread]
      },
    },
    driveApp: {
      getFileById: (id) => {
        return {
          getAs: (mimeType) => ({
            setName: (name) => name,
            name: 'Test welcome pdf.pdf',
            mimeType: mimeType,
            content: 'mock pdf content',
          }),
          makeCopy: () => {
            return {
              getId: () => id,
              setTrashed: () => true,
            }
          },
        }
      },
    },
    documentApp: {
      openById: (id) => ({
        getBody: () => ({
          replaceText: (search, replacement) =>
            logger.log(`Mock replace ${search} -> ${replacement}`),
          findText: (search) => ({ getMatch: () => search }),
        }),
        getName: () => 'Test welcome letter.docx',
        saveAndClose: () => logger.log(`Mock saveAndClose for doc ${id}`),
      }),
    },
  }
}
// #endregion

// #region Membership Status
const MEMBERSHIP_STATUS = {
  ACTIVE: 'ACTIVE',
  EXPIRED: 'EXPIRED',
  NO_PAYMENT: 'NO_PAYMENT',
}

function buildPaymentsIndex(spreadsheet) {
  const paymentsSheet = spreadsheet.getSheetByName('PAYMENTS')
  if (!paymentsSheet) {
    throw new Error('PAYMENTS sheet not found')
  }
  const data = paymentsSheet.getDataRange().getValues()
  if (!data || data.length < 2) {
    return { emailToPayments: new Map(), phoneToPayments: new Map() }
  }
  const headers = data[0].map((h) =>
    String(h || '')
      .trim()
      .toLowerCase()
  )
  const col = (candidates) => {
    for (let i = 0; i < headers.length; i++) {
      if (candidates.includes(headers[i])) return i
    }
    return -1
  }
  const amountCol = col(['amount', 'monto', 'cantidad'])
  const senderEmailCol = col(['sender email', 'sender_email', 'e-mail', 'email'])
  const senderPhoneCol = col([
    'sender phone',
    'sender_phone',
    'telefono',
    'teléfono',
    'tel',
    'celular',
    'whatsapp',
  ])
  const paymentDateTimeCol = col(['payment datetime', 'payment_datetime'])
  const paymentDateCol = col(['payment date', 'payment_date', 'fecha de pago'])
  const emailDateCol = col(['email date', 'email_date'])
  const paymentTimeCol = col(['payment time', 'payment_time', 'hora'])
  const messageIdCol = col(['message id', 'message_id'])

  const emailToPayments = new Map()
  const phoneToPayments = new Map()

  for (let r = 1; r < data.length; r++) {
    const row = data[r]
    const rawAmount = amountCol !== -1 ? row[amountCol] : ''
    const amount = parseAmountNumber(rawAmount)
    const email = senderEmailCol !== -1 ? normalizeEmail(row[senderEmailCol]) : ''
    const phone = senderPhoneCol !== -1 ? normalizePhone(row[senderPhoneCol]) : ''
    let when = null
    const dt = paymentDateTimeCol !== -1 ? row[paymentDateTimeCol] : null
    if (dt instanceof Date && !isNaN(dt)) when = dt
    if (!when && paymentDateCol !== -1) {
      const d = row[paymentDateCol]
      if (d instanceof Date && !isNaN(d)) when = d
      if (paymentTimeCol !== -1) {
        // best effort: if time is a string, Date parsing handles it poorly; ignore to keep logic simple
      }
    }
    if (!when && emailDateCol !== -1) {
      const ed = row[emailDateCol]
      if (ed instanceof Date && !isNaN(ed)) when = ed
    }
    const messageId = messageIdCol !== -1 ? String(row[messageIdCol] || '') : ''

    if (!email && !phone) continue
    if (!when) continue

    const p = { date: when, amount, messageId, kind: 'AUTO' }
    if (email) {
      const arr = emailToPayments.get(email) || []
      arr.push(p)
      emailToPayments.set(email, arr)
    }
    if (phone) {
      const arr = phoneToPayments.get(phone) || []
      arr.push(p)
      phoneToPayments.set(phone, arr)
    }
  }

  // Include MANUAL_PAYMENTS (optional sheet)
  const manualSheet = spreadsheet.getSheetByName('MANUAL_PAYMENTS')
  if (manualSheet) {
    const mData = manualSheet.getDataRange().getValues()
    if (mData && mData.length > 1) {
      const mHeaders = mData[0].map((h) =>
        String(h || '')
          .trim()
          .toLowerCase()
      )
      const mCol = (cands) => {
        for (let i = 0; i < mHeaders.length; i++) {
          if (cands.includes(mHeaders[i])) return i
        }
        return -1
      }
      const mEmailCol = mCol(['e-mail', 'email'])
      const mPhoneCol = mCol(['teléfono', 'telefono', 'phone', 'tel'])
      const mAmountCol = mCol(['amount', 'monto', 'cantidad'])
      const mDateCol = mCol(['date', 'fecha'])
      const mTypeCol = mCol(['payment_type'])
      for (let r = 1; r < mData.length; r++) {
        const row = mData[r]
        const email = mEmailCol !== -1 ? normalizeEmail(row[mEmailCol]) : ''
        const phone = mPhoneCol !== -1 ? normalizePhone(row[mPhoneCol]) : ''
        let when = null
        const d = mDateCol !== -1 ? row[mDateCol] : null
        if (d instanceof Date && !isNaN(d)) when = d
        else if (typeof d === 'string' && d) {
          const parsed = new Date(d)
          if (!isNaN(parsed)) when = parsed
        }
        const rawAmount = mAmountCol !== -1 ? row[mAmountCol] : ''
        const amount = parseAmountNumber(rawAmount)
        const ptype =
          mTypeCol !== -1
            ? String(row[mTypeCol] || '')
                .trim()
                .toUpperCase()
            : ''
        if (!email && !phone) continue
        if (!when) continue
        const p = {
          date: when,
          amount,
          messageId: '',
          kind: ptype === MANUAL_PAYMENT_TYPE.GIFT ? 'GIFT' : 'MANUAL',
        }
        if (email) {
          const arr = emailToPayments.get(email) || []
          arr.push(p)
          emailToPayments.set(email, arr)
        }
        if (phone) {
          const arr = phoneToPayments.get(phone) || []
          arr.push(p)
          phoneToPayments.set(phone, arr)
        }
      }
    }
  }

  return { emailToPayments, phoneToPayments }
}

function parseAmountNumber(value) {
  if (value === null || value === undefined) return NaN
  if (typeof value === 'number') return value
  const txt = String(value)
    .replace(/[^0-9.,-]/g, '')
    .replace(/,/g, '')
  const num = parseFloat(txt)
  return isNaN(num) ? NaN : num
}

function getMembershipStatusForMember(input, options) {
  // input: { sacEmail?, personalEmail?, phone? }
  // options: { spreadsheet?, paymentsIndex?, membershipFee? }
  const membershipFee = options && options.membershipFee ? options.membershipFee : MEMBERSHIP_FEE
  const spreadsheet =
    options && options.spreadsheet ? options.spreadsheet : SpreadsheetApp.openById(SPREADSHEET_ID)
  const paymentsIndex =
    options && options.paymentsIndex ? options.paymentsIndex : buildPaymentsIndex(spreadsheet)
  const now = new Date()

  const personal = normalizeEmail(input && input.personalEmail)
  const phoneKey = normalizePhone(input && input.phone)

  // Collect candidate payments once, dedup by messageId
  const candidates = []
  const seen = new Set()

  const pushPayments = (arr) => {
    if (!arr) return
    for (let i = 0; i < arr.length; i++) {
      const p = arr[i]
      const id = p.messageId || `${p.date.getTime()}-${p.amount}`
      if (!seen.has(id)) {
        candidates.push(p)
        seen.add(id)
      }
    }
  }

  if (personal && paymentsIndex.emailToPayments.has(personal))
    pushPayments(paymentsIndex.emailToPayments.get(personal))
  if (phoneKey && paymentsIndex.phoneToPayments.has(phoneKey))
    pushPayments(paymentsIndex.phoneToPayments.get(phoneKey))

  if (candidates.length === 0) {
    return {
      status: MEMBERSHIP_STATUS.NO_PAYMENT,
      reason: 'No valid membership payments found',
      lastValidPayment: null,
    }
  }

  // Find latest valid payment across all time
  let latestValid = null
  for (let i = 0; i < candidates.length; i++) {
    const p = candidates[i]
    const isGift = p.kind === MANUAL_PAYMENT_TYPE.GIFT || p.kind === 'GIFT'
    const amountOk = typeof p.amount === 'number' && p.amount === membershipFee
    if (isGift || amountOk) {
      if (!latestValid || p.date > latestValid.date) latestValid = p
    }
  }

  if (!latestValid) {
    return {
      status: MEMBERSHIP_STATUS.NO_PAYMENT,
      reason: 'Payments exist but none with required fee',
      lastValidPayment: null,
    }
  }

  // Rolling one-year validity: now < (lastValid + 1 year) => ACTIVE
  const until = new Date(latestValid.date.getTime())
  until.setFullYear(until.getFullYear() + 1)
  const isActive = now < until

  return {
    status: isActive ? MEMBERSHIP_STATUS.ACTIVE : MEMBERSHIP_STATUS.EXPIRED,
    reason: '',
    lastValidPayment: {
      message_id: latestValid.messageId || '',
      date: latestValid.date,
      amount: latestValid.amount,
    },
  }
}

// #endregion

// #region Manual Overrides
let MANUAL_OVERRIDE_RANGE = '' // Manual override range, e.g. '5-15'

// Run once in the editor after a deploy. The editor finds OAuth scopes only in
// direct calls, and the rest of the script reaches ScriptApp through a variable.
// This direct call makes the editor ask for the trigger permission.
function manual_authorizeTriggers() {
  const triggers = ScriptApp.getProjectTriggers()
  Logger.log(`Trigger permission granted. The project has ${triggers.length} triggers.`)
}

function manual_sendTestEmail() {
  setupServices({})
  // Use a template that delivers to NOTIFICATION_EMAIL to test lazy loading
  const userData = {
    firstName: 'Test',
    initial: '',
    lastName: 'User',
    slastName: '',
    email: 'test@example.com',
    phone: '',
  }
  const result = sendTemplatedEmail('EMAIL_CREATION_FAILURE', userData)
  if (result.success) {
    Logger.log('Test template email sent successfully (lazy load verified)')
  } else {
    Logger.log('Test template email failed: ' + result.error)
  }
}

function manual_sendTestWelcomeEmail() {
  setupServices({})

  const recipient = NOTIFICATION_EMAIL
  if (!recipient) {
    Logger.log('Test welcome email aborted: NOTIFICATION_EMAIL is not set')
    return
  }

  // sendWelcomeEmail generates and attaches all member documents:
  // membership certificate PDF + welcome letter PDF
  const accountData = {
    userData: {
      firstName: 'Prueba',
      initial: 'T',
      lastName: 'Bienvenida',
      slastName: 'SAC',
      email: recipient,
    },
  }

  const result = sendWelcomeEmail(accountData)
  if (result.success) {
    Logger.log(`Test welcome email sent to ${recipient}`)
  } else {
    Logger.log(`Test welcome email failed: ${result.error}`)
  }
}

function manual_reprocessRawSheet() {
  setupServices({})

  const spreadsheet = SpreadsheetApp.openById(SPREADSHEET_ID)
  const rawSheet = spreadsheet.getSheetByName('RAW')

  if (!rawSheet) {
    logger.log('RAW sheet not found for manual reprocessing')
    return
  }

  const lastRow = rawSheet.getLastRow()
  if (lastRow <= 1) {
    logger.log('RAW sheet has no data rows to process')
    return
  }

  let startRow = 2
  let endRow = lastRow
  if (MANUAL_OVERRIDE_RANGE) {
    const parts = MANUAL_OVERRIDE_RANGE.split('-')
      .map((part) => part.trim())
      .filter(Boolean)
    if (parts.length > 0) {
      const parsedStart = parseInt(parts[0], 10)
      if (!isNaN(parsedStart)) {
        startRow = Math.max(2, parsedStart)
      }
    }
    if (parts.length > 1) {
      const parsedEnd = parseInt(parts[1], 10)
      if (!isNaN(parsedEnd)) {
        endRow = Math.min(lastRow, parsedEnd)
      }
    }
  }

  if (endRow < startRow) {
    logger.log(`Manual reprocess aborted: invalid range ${startRow}-${endRow}`)
    return
  }

  const rowsToProcess = endRow - startRow + 1
  logger.log(
    `Manual reprocess starting: processing ${rowsToProcess} row(s) from RAW (range ${startRow}-${endRow})`
  )

  // Only rows the owner confirmed, or rows from before the confirmation step
  // (blank status), may reach CLEAN. A PENDING, SUPERSEDED, EXPIRED,
  // RATE_LIMITED, or INVALID row can be a fake submission.
  const columns = ensureRawConfirmColumns(rawSheet)
  const processable = [CONFIRM_STATUS.CONFIRMED, CONFIRM_STATUS.CONFIRMED_FAILED]

  let processed = 0
  let skipped = 0
  for (let row = startRow; row <= endRow; row++) {
    const status = String(rawSheet.getRange(row, columns.confirm_status).getValue() || '').trim()
    if (status !== '' && processable.indexOf(status) === -1) {
      skipped++
      continue
    }
    const range = rawSheet.getRange(row, 1, 1, rawSheet.getLastColumn())
    const event = {
      source: spreadsheet,
      range,
    }

    try {
      handleFormSubmission(event)
      processed++
    } catch (error) {
      logger.log(`Manual reprocess failed at row ${row}: ${error.message}`)
    }
  }

  logger.log(
    `Manual reprocess completed: ${processed} row(s) handled from RAW, skipped ${skipped} unconfirmed row(s)`
  )
}

function manual_normalizePhonesInClean() {
  setupServices({})

  const spreadsheet = SpreadsheetApp.openById(SPREADSHEET_ID)
  const cleanSheet = spreadsheet.getSheetByName('CLEAN')

  if (!cleanSheet) {
    logger.log('CLEAN sheet not found for phone normalization')
    return
  }

  const lastRow = cleanSheet.getLastRow()
  if (lastRow <= 1) {
    logger.log('CLEAN sheet has no data rows to process')
    return
  }

  const headers = cleanSheet.getRange(1, 1, 1, cleanSheet.getLastColumn()).getValues()[0]
  const phoneColIndex = findPhoneColumnIndex(headers)
  if (phoneColIndex === -1) {
    logger.log('Phone column not found in CLEAN; aborting normalization')
    return
  }

  let startRow = 2
  let endRow = lastRow
  if (MANUAL_OVERRIDE_RANGE) {
    const parts = MANUAL_OVERRIDE_RANGE.split('-')
      .map((part) => part.trim())
      .filter(Boolean)
    if (parts.length > 0) {
      const parsedStart = parseInt(parts[0], 10)
      if (!isNaN(parsedStart)) startRow = Math.max(2, parsedStart)
    }
    if (parts.length > 1) {
      const parsedEnd = parseInt(parts[1], 10)
      if (!isNaN(parsedEnd)) endRow = Math.min(lastRow, parsedEnd)
    }
  }

  if (endRow < startRow) {
    logger.log(`Phone normalization aborted: invalid range ${startRow}-${endRow}`)
    return
  }

  let updated = 0
  for (let row = startRow; row <= endRow; row++) {
    try {
      const cell = cleanSheet.getRange(row, phoneColIndex + 1)
      const value = cell.getValue()
      const formatted = formatPhoneForSheet(value)
      if (String(value) !== formatted && formatted) {
        cell.setValue(formatted)
        updated++
      }
    } catch (e) {
      logger.log(`Phone normalization failed at row ${row}: ${e.message}`)
    }
  }

  logger.log(
    `Phone normalization completed: updated ${updated} row(s) in CLEAN (${startRow}-${endRow})`
  )
}

function manual_validateNewUsersExists() {
  setupServices({})

  const spreadsheet = SpreadsheetApp.openById(SPREADSHEET_ID)
  const cleanSheet = spreadsheet.getSheetByName('CLEAN')
  const newMembersSheet = spreadsheet.getSheetByName('NEW_MEMBERS_2025')

  if (!cleanSheet || !newMembersSheet) {
    logger.log('CLEAN or NEW_MEMBERS_2025 sheet not found')
    return
  }

  const newMembersLastRow = newMembersSheet.getLastRow()
  if (newMembersLastRow <= 1) {
    logger.log('NEW_MEMBERS_2025 sheet has no data rows to process')
    return
  }

  const newMembersHeaders = newMembersSheet
    .getRange(1, 1, 1, newMembersSheet.getLastColumn())
    .getValues()[0]
  const newMembersEmailIdx = newMembersHeaders.indexOf('E-mail')
  const newMembersPhoneIdx = findPhoneColumnIndex(newMembersHeaders)
  const firstNameIdx =
    newMembersHeaders.indexOf('Nombre') !== -1
      ? newMembersHeaders.indexOf('Nombre')
      : newMembersHeaders.indexOf('first name') !== -1
        ? newMembersHeaders.indexOf('first name')
        : -1
  const lastNameIdx =
    newMembersHeaders.indexOf('Apellidos') !== -1
      ? newMembersHeaders.indexOf('Apellidos')
      : newMembersHeaders.indexOf('last name') !== -1
        ? newMembersHeaders.indexOf('last name')
        : -1

  if (newMembersEmailIdx === -1) {
    logger.log('E-mail column not found in NEW_MEMBERS_2025')
    return
  }

  // Determine range for NEW_MEMBERS_2025
  let startRow = 2
  let endRow = newMembersLastRow
  if (MANUAL_OVERRIDE_RANGE) {
    const parts = MANUAL_OVERRIDE_RANGE.split('-')
      .map((part) => part.trim())
      .filter(Boolean)
    if (parts.length > 0) {
      const parsedStart = parseInt(parts[0], 10)
      if (!isNaN(parsedStart)) startRow = Math.max(2, parsedStart)
    }
    if (parts.length > 1) {
      const parsedEnd = parseInt(parts[1], 10)
      if (!isNaN(parsedEnd)) endRow = Math.min(newMembersLastRow, parsedEnd)
    }
  }

  if (endRow < startRow) {
    logger.log(`User existence validation aborted: invalid range ${startRow}-${endRow}`)
    return
  }

  // Get all emails from CLEAN for fast lookup
  const cleanData = cleanSheet.getDataRange().getValues()
  const cleanHeaders = cleanData[0]
  const cleanEmailIdx = cleanHeaders.indexOf('E-mail')
  if (cleanEmailIdx === -1) {
    logger.log('E-mail column not found in CLEAN')
    return
  }

  const cleanEmails = new Set()
  for (let i = 1; i < cleanData.length; i++) {
    const email = String(cleanData[i][cleanEmailIdx] || '')
      .trim()
      .toLowerCase()
    if (email) cleanEmails.add(email)
  }

  logger.log(`Loaded ${cleanData.length - 1} emails from CLEAN for lookup`)

  // Iterate NEW_MEMBERS_2025 and check existence
  const foundUsers = []
  const notFoundUsers = []
  const withValidPayments = []
  const withoutValidPayments = []
  const paymentsIndex = buildPaymentsIndex(spreadsheet)
  for (let row = startRow; row <= endRow; row++) {
    try {
      const rowValues = newMembersSheet
        .getRange(row, 1, 1, newMembersSheet.getLastColumn())
        .getValues()[0]
      const personalEmail = String(rowValues[newMembersEmailIdx] || '')
        .trim()
        .toLowerCase()
      const phoneRaw = newMembersPhoneIdx !== -1 ? rowValues[newMembersPhoneIdx] : ''
      const phone = normalizePhone(phoneRaw)

      if (!personalEmail) continue

      const firstName = String(rowValues[firstNameIdx] || '').trim()
      const lastName = String(rowValues[lastNameIdx] || '').trim()
      const displayName = `${firstName} ${lastName}`.trim() || '[unknown name]'

      if (cleanEmails.has(personalEmail)) {
        foundUsers.push(`${displayName} (${personalEmail}) [row ${row}]`)
      } else {
        notFoundUsers.push(`${displayName} (${personalEmail}) [row ${row}]`)
      }

      // Check valid payment status (ACTIVE = valid within rolling year; gifts count)
      try {
        const status = getMembershipStatusForMember(
          { personalEmail, phone },
          { spreadsheet, paymentsIndex }
        )
        if (status && status.status === MEMBERSHIP_STATUS.ACTIVE) {
          withValidPayments.push({ email: personalEmail, phone })
        } else {
          withoutValidPayments.push({ email: personalEmail, phone })
        }
      } catch (e) {
        logger.log(`Payment status check failed for ${personalEmail} at row ${row}: ${e.message}`)
      }
    } catch (e) {
      logger.log(`Error processing NEW_MEMBERS_2025 row ${row}: ${e.message}`)
    }
  }

  // Log summaries
  logger.log(`USERS FOUND IN CLEAN: ${foundUsers.length}`)
  logger.log(
    `USERS NOT FOUND IN CLEAN: ${notFoundUsers.length} ${notFoundUsers.join(', ') || 'none'}`
  )
  logger.log(`USERS WITH VALID PAYMENTS: ${withValidPayments.length}`)
  logger.log(`USERS WITHOUT VALID PAYMENTS: ${withoutValidPayments.length}`)
  for (let i = 0; i < withoutValidPayments.length; i++) {
    const u = withoutValidPayments[i]
    const emailStr = u.email || ''
    const phoneStr = u.phone || ''
    logger.log(`${emailStr}${emailStr && phoneStr ? ' ' : ''}${phoneStr}`)
  }

  if (notFoundUsers.length > 0) {
    logger.log('[WARN] Not found users may need to be added to CLEAN manually')
  }
}

function manual_reconcileRenewal() {
  setupServices({})
  const spreadsheet = SpreadsheetApp.openById(SPREADSHEET_ID)
  const renewalsSheet = spreadsheet.getSheetByName(RENEWAL_SHEET_NAME)
  const cleanSheet = spreadsheet.getSheetByName('CLEAN')
  const manualSheet =
    spreadsheet.getSheetByName('MANUAL_PAYMENTS') || spreadsheet.insertSheet('MANUAL_PAYMENTS')

  if (!renewalsSheet || !cleanSheet) {
    logger.log('RENEWAL_MEMBERS_2025 or CLEAN sheet not found')
    return
  }

  // Prepare MANUAL_PAYMENTS headers if first time
  if (manualSheet.getLastRow() === 0) {
    manualSheet
      .getRange(1, 1, 1, 6)
      .setValues([['E-mail', 'Teléfono', 'amount', 'date', 'payment_type', 'notes']])
  }

  // Build PAYMENTS index once
  const paymentsIndex = buildPaymentsIndex(spreadsheet)

  const lastRow = renewalsSheet.getLastRow()
  if (lastRow <= 1) {
    logger.log(`${RENEWAL_SHEET_NAME} has no data rows to process`)
    return
  }

  // Helpers for headers
  const renewHeaders = renewalsSheet.getRange(1, 1, 1, renewalsSheet.getLastColumn()).getValues()[0]
  const normRenew = renewHeaders.map((h) =>
    String(h || '')
      .trim()
      .toLowerCase()
  )
  const rcol = (cands) => {
    for (let i = 0; i < normRenew.length; i++) if (cands.includes(normRenew[i])) return i
    return -1
  }
  const rEmailIdx = rcol(['e-mail', 'email'])
  const rPhoneIdx = rcol(['teléfono', 'telefono', 'phone', 'tel'])

  const cleanHeaders = cleanSheet.getRange(1, 1, 1, cleanSheet.getLastColumn()).getValues()[0]
  const cleanEmailIdx = cleanHeaders.indexOf('E-mail')
  const cleanPhoneIdx = findPhoneColumnIndex(cleanHeaders)

  // Manual payments index for dedupe/update (by email/phone for RENEWAL_YEAR)
  const mData = manualSheet.getDataRange().getValues()
  const mHeaders = mData[0] || []
  const mNorm = mHeaders.map((h) =>
    String(h || '')
      .trim()
      .toLowerCase()
  )
  const mcol = (cands) => {
    for (let i = 0; i < mNorm.length; i++) if (cands.includes(mNorm[i])) return i
    return -1
  }
  const mEmailCol = mcol(['e-mail', 'email'])
  const mPhoneCol = mcol(['teléfono', 'telefono', 'phone', 'tel'])
  const mAmountCol = mcol(['amount', 'monto'])
  const mDateCol = mcol(['date', 'fecha'])
  const mTypeCol = mcol(['payment_type'])
  const mNotesCol = mcol(['notes'])
  const manualRows = mData.slice(1)

  const findManualRowForYear = (email, phone) => {
    if (!manualRows || manualRows.length === 0) return -1
    for (let i = 0; i < manualRows.length; i++) {
      const row = manualRows[i]
      const emailVal = mEmailCol !== -1 ? normalizeEmail(row[mEmailCol]) : ''
      const phoneVal = mPhoneCol !== -1 ? normalizePhone(row[mPhoneCol]) : ''
      const d = mDateCol !== -1 ? row[mDateCol] : null
      let year = null
      if (d instanceof Date && !isNaN(d)) year = d.getFullYear()
      else if (typeof d === 'string' && d) {
        const parsed = new Date(d)
        if (!isNaN(parsed)) year = parsed.getFullYear()
      }
      if (year !== RENEWAL_YEAR) continue
      if (
        (email && emailVal && emailVal === email) ||
        (!email && phone && phoneVal && phoneVal === phone)
      ) {
        return i + 2 // data starts at row 2
      }
    }
    return -1
  }

  // Counters
  let processed = 0
  let skippedMissingClean = 0
  let skippedWithValidPayment = 0
  let manualUpdated = 0
  let manualInserted = 0

  // Determine range per MANUAL_OVERRIDE_RANGE
  let startRow = 2
  let endRow = lastRow
  if (MANUAL_OVERRIDE_RANGE) {
    const parts = MANUAL_OVERRIDE_RANGE.split('-')
      .map((p) => p.trim())
      .filter(Boolean)
    if (parts.length > 0) {
      const a = parseInt(parts[0], 10)
      if (!isNaN(a)) startRow = Math.max(2, a)
    }
    if (parts.length > 1) {
      const b = parseInt(parts[1], 10)
      if (!isNaN(b)) endRow = Math.min(lastRow, b)
    }
  }
  if (endRow < startRow) {
    logger.log(`manual_reconcileRenewal aborted: invalid range ${startRow}-${endRow}`)
    return
  }

  for (let row = startRow; row <= endRow; row++) {
    try {
      const values = renewalsSheet.getRange(row, 1, 1, renewalsSheet.getLastColumn()).getValues()[0]
      const personalEmail = rEmailIdx !== -1 ? normalizeEmail(values[rEmailIdx]) : ''
      const phone = rPhoneIdx !== -1 ? normalizePhone(values[rPhoneIdx]) : ''
      if (!personalEmail && !phone) {
        skippedMissingClean++
        continue
      }

      // Find matching CLEAN row (email preferred, else phone)
      let cleanRow = -1
      if (personalEmail && cleanEmailIdx !== -1) {
        cleanRow = findMatchingEmailRow(cleanSheet, cleanEmailIdx, personalEmail)
      }
      if (cleanRow === -1 && phone && cleanPhoneIdx !== -1) {
        cleanRow = findMatchingPhoneRow(cleanSheet, cleanPhoneIdx, phone)
      }
      if (cleanRow === -1) {
        logger.log(`[WARN] manual_reconcileRenewal: No CLEAN match for ${personalEmail || phone}`)
        skippedMissingClean++
        continue
      }

      // Check valid payment in PAYMENTS for RENEWAL_YEAR
      let hasValidPayment = false
      const candidates = []
      if (personalEmail && paymentsIndex.emailToPayments.has(personalEmail)) {
        candidates.push.apply(candidates, paymentsIndex.emailToPayments.get(personalEmail))
      }
      if (phone && paymentsIndex.phoneToPayments.has(phone)) {
        candidates.push.apply(candidates, paymentsIndex.phoneToPayments.get(phone))
      }
      for (let i = 0; i < candidates.length; i++) {
        const p = candidates[i]
        if (!(p.date instanceof Date) || isNaN(p.date)) continue
        const py = p.date.getFullYear()
        if (py !== RENEWAL_YEAR) continue
        const amountOk = typeof p.amount === 'number' && p.amount === MEMBERSHIP_FEE
        if (amountOk) {
          hasValidPayment = true
          break
        }
      }
      if (hasValidPayment) {
        skippedWithValidPayment++
        continue
      }

      // Upsert/update into MANUAL_PAYMENTS for this year
      const targetEmail = personalEmail || ''
      const targetPhone = phone || ''
      const existingRow = findManualRowForYear(targetEmail, targetPhone)
      const now = new Date()
      if (existingRow !== -1) {
        // Update date and notes, keep amount/type
        if (mDateCol !== -1) manualSheet.getRange(existingRow, mDateCol + 1).setValue(now)
        if (mNotesCol !== -1) {
          const prev = String(manualSheet.getRange(existingRow, mNotesCol + 1).getValue() || '')
          const updated = prev
            ? prev + '; reconciliation via manual_reconcileRenewal'
            : 'reconciliation via manual_reconcileRenewal'
          manualSheet.getRange(existingRow, mNotesCol + 1).setValue(updated)
        }
        manualUpdated++
      } else {
        const payload = new Array(Math.max(6, manualSheet.getLastColumn())).fill('')
        if (mEmailCol !== -1) payload[mEmailCol] = targetEmail
        if (mPhoneCol !== -1) payload[mPhoneCol] = targetPhone
        if (mAmountCol !== -1) payload[mAmountCol] = MEMBERSHIP_FEE
        if (mDateCol !== -1) payload[mDateCol] = now
        if (mTypeCol !== -1) payload[mTypeCol] = MANUAL_PAYMENT_TYPE.ADJUSTMENT
        if (mNotesCol !== -1) payload[mNotesCol] = 'reconciliation via manual_reconcileRenewal'
        manualSheet.appendRow(payload)
        manualInserted++
      }

      processed++
    } catch (e) {
      logger.log(`manual_reconcileRenewal error at row ${row}: ${e.message}`)
    }
  }

  logger.log(
    `manual_reconcileRenewal summary: processed=${processed}, skipped_missing_clean=${skippedMissingClean}, skipped_with_valid_payment=${skippedWithValidPayment}, manual_updated=${manualUpdated}, manual_inserted=${manualInserted}`
  )
}

let MANUAL_PAYMENT_SEARCH_WINDOW_RANGE = '' // e.g. '30' for 0-30 days, '30-60' for 30-60 days
function manual_reconcilePaymentsFromEmail() {
  setupServices({})

  // Build time window query: supports 'N' (0..N days) or 'A-B' (A..B days)
  let queryTime = ''
  const rangeStr = String(MANUAL_PAYMENT_SEARCH_WINDOW_RANGE || '').trim()
  if (rangeStr) {
    const parts = rangeStr
      .split('-')
      .map((p) => parseInt(p.trim(), 10))
      .filter((n) => !isNaN(n) && n > 0)
    if (parts.length === 1) {
      queryTime = `newer_than:${parts[0]}d`
    } else if (parts.length >= 2) {
      // Gmail doesn't support older_than+newer_than combined on the same query reliably per docs,
      // but in practice we can AND them together.
      const a = Math.min(parts[0], parts[1])
      const b = Math.max(parts[0], parts[1])
      queryTime = `newer_than:${b}d older_than:${a}d`
    }
  }
  const query = `from:${EMAIL_FILTER_SENDER} to:${EMAIL_FILTER_RECEIVER} subject:${EMAIL_FILTER_SUBJECT_CONTAINS} ${queryTime}`

  let threads = []
  try {
    threads = gmailApp.search(query)
  } catch (e) {
    logger.log(`[ERROR] manual_reconcilePaymentsFromEmail search failed: ${e.message}`)
    return
  }

  let scannedThreads = 0
  let scannedMessages = 0
  let inserted = 0
  let duplicates = 0

  const spreadsheet = SpreadsheetApp.openById(SPREADSHEET_ID)
  const paymentsSheet = spreadsheet.getSheetByName('PAYMENTS')
  if (!paymentsSheet) {
    throw new Error('PAYMENTS sheet not found in target spreadsheet. This must exist.')
  }

  threads.forEach((thread) => {
    scannedThreads++
    const messages = thread.getMessages()
    messages.forEach((msg) => {
      scannedMessages++
      try {
        const messageId = msg.getId()
        if (findExistingPayment(paymentsSheet, messageId)) {
          duplicates++
          return
        }
        const paymentData = extractPaymentData(msg)
        insertPaymentRecord(paymentsSheet, paymentData)
        inserted++
      } catch (e) {
        logger.log(`[ERROR] manual_reconcilePaymentsFromEmail failed on message: ${e.message}`)
      }
    })
  })

  logger.log(
    `manual_reconcilePaymentsFromEmail summary: threads=${scannedThreads}, messages=${scannedMessages}, inserted=${inserted}, duplicates=${duplicates}`
  )
}

let MANUAL_PAYMENT_ROW_NUMBER = -1
function manual_processManualPaymentRow() {
  setupServices({})

  const spreadsheet = SpreadsheetApp.openById(SPREADSHEET_ID)
  const manualSheet = spreadsheet.getSheetByName('MANUAL_PAYMENTS')
  if (!manualSheet) {
    logger.log('Manual payments sheet not found')
    return
  }

  const lastRow = manualSheet.getLastRow()
  if (lastRow < 2) {
    logger.log('Manual payments sheet has no data rows')
    return
  }

  if (MANUAL_PAYMENT_ROW_NUMBER < 0) {
    logger.log('Manual payment row number is not configured')
    return
  }

  const targetRow = Number(MANUAL_PAYMENT_ROW_NUMBER)
  if (isNaN(targetRow) || targetRow < 2) {
    logger.log(`Manual payment row ${MANUAL_PAYMENT_ROW_NUMBER} is invalid`)
    return
  }

  if (targetRow > lastRow) {
    logger.log(`Manual payment row ${targetRow} is outside the available range (2-${lastRow})`)
    return
  }

  const headers = manualSheet.getRange(1, 1, 1, manualSheet.getLastColumn()).getValues()[0]
  const rowValues = manualSheet
    .getRange(targetRow, 1, 1, manualSheet.getLastColumn())
    .getValues()[0]

  const findIndex = (candidates) => {
    for (let i = 0; i < headers.length; i++) {
      const normalized = String(headers[i] || '')
        .trim()
        .toLowerCase()
      if (candidates.includes(normalized)) return i
    }
    return -1
  }

  const emailIdx = findIndex(['e-mail', 'email'])
  const phoneIdx = findIndex(['teléfono', 'telefono', 'phone', 'tel'])
  const amountIdx = findIndex(['amount', 'monto', 'cantidad'])
  const dateIdx = findIndex(['date', 'fecha'])
  const typeIdx = findIndex(['payment_type'])

  const rawEmail = emailIdx !== -1 ? rowValues[emailIdx] : ''
  const rawPhone = phoneIdx !== -1 ? rowValues[phoneIdx] : ''
  const normalizedEmail = normalizeEmail(rawEmail)
  const normalizedPhone = rawPhone ? normalizePhone(rawPhone) : ''

  if (!normalizedEmail && !normalizedPhone) {
    logger.log(`Manual payment row ${targetRow} is missing both email and phone`)
    return
  }

  const rawAmount = amountIdx !== -1 ? rowValues[amountIdx] : ''
  const amount = parseAmountNumber(rawAmount)
  if (isNaN(amount)) {
    logger.log(`Manual payment row ${targetRow} has invalid amount: ${rawAmount}`)
    return
  }

  const manualDateValue = dateIdx !== -1 ? rowValues[dateIdx] : null
  const paymentDatetime = parseManualPaymentDate(manualDateValue) || new Date()

  const tz =
    typeof Session !== 'undefined' && typeof Session.getScriptTimeZone === 'function'
      ? Session.getScriptTimeZone()
      : 'UTC'
  const formatField = (dateValue, pattern) => {
    if (!dateValue) return ''
    if (utilities && typeof utilities.formatDate === 'function') {
      return utilities.formatDate(dateValue, tz, pattern)
    }
    return dateValue.toISOString()
  }

  const payment_date = formatField(paymentDatetime, 'yyyy-MM-dd')
  const payment_time = formatField(paymentDatetime, 'HH:mm:ss')

  const rawType =
    typeIdx !== -1
      ? String(rowValues[typeIdx] || '')
          .trim()
          .toUpperCase()
      : ''
  const paymentType = rawType || 'MANUAL'

  const cleanSheet = spreadsheet.getSheetByName('CLEAN')
  if (!cleanSheet) {
    logger.log('CLEAN sheet not found for manual payment processing')
    return
  }

  const context = {
    cleanSheet,
    senderEmail: normalizedEmail,
    sentAmount: amount,
    senderPhone: normalizedPhone,
    senderPhoneRaw: rawPhone,
    paymentDate: payment_date,
    paymentTime: payment_time,
    paymentDatetime,
    paymentMessage: `Manual payment row ${targetRow}`,
    recipientName: 'Manual override',
    emailSubject: `Manual payment (${paymentType})`,
    emailFrom: '',
    emailTo: '',
    messageId: `manual-row-${targetRow}-${paymentDatetime.getTime()}`,
    paymentService: `Manual/${paymentType}`,
    serviceProvider: 'Manual entry',
    logPrefix: `Manual payment row ${targetRow}`,
    templateData: {
      sender_name: 'Manual override',
      sender_email: normalizedEmail,
      sender_phone: normalizedPhone,
      amount,
      payment_date,
      payment_time,
      payment_message: `Manual payment row ${targetRow}`,
      email_subject: `Manual payment (${paymentType})`,
      email_from: '',
      email_to: '',
      message_id: `manual-row-${targetRow}-${paymentDatetime.getTime()}`,
      payment_service: `Manual/${paymentType}`,
      service_provider: 'Manual entry',
    },
  }

  processPaymentRecordContext(context)
}

function parseManualPaymentDate(value) {
  if (value instanceof Date && !isNaN(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = new Date(value)
    if (!isNaN(parsed)) return parsed
  }
  if (typeof value === 'number' && !isNaN(value)) {
    const parsed = new Date(value)
    if (!isNaN(parsed)) return parsed
  }
  return null
}
// #endregion

// #region Script Properties
let NOTIFICATION_EMAIL // Notification email address
let CC_EMAIL // CC email address used when sending welcom email and simple credentials email
let BCC_EMAIL // BCC email address used when sending welcom email and simple credentials email
let MEMBERSHIP_CERTIFICATE_TEMPLATE_ID // Membership certificate template ID
let WELCOME_LETTER_TEMPLATE_ID // Welcome letter template ID
let SPREADSHEET_ID // Spreadsheet ID
// #endregion

// #region Global service variables
let logger
let workspaceDirectory
let gmailApp
let driveApp
let utilities
let documentApp
let lockService
let scriptApp
let propertiesService
let spreadsheetApp
const EMAIL_FILTER_SENDER = 'finance@sociedadastronomia.com'
const EMAIL_FILTER_RECEIVER = 'finance@sociedadastronomia.com'
const EMAIL_SEARCH_WINDOW_DAYS = 14
const EMAIL_FILTER_SUBJECT_CONTAINS = '{paid pagó}'
const SAC_DOMAIN = '@sociedadastronomia.com'
// Renewal reconciliation explicit scope
const RENEWAL_YEAR = 2025
const RENEWAL_SHEET_NAME = 'RENEWAL_MEMBERS_2025'
// Manual payments enum for sheet column payment_type
const MANUAL_PAYMENT_TYPE = Object.freeze({
  GIFT: 'GIFT',
  ADJUSTMENT: 'ADJUSTMENT',
  INTERNAL: 'INTERNAL',
  MANUAL: 'MANUAL',
})
// Confirmation of form submissions. See
// docs/superpowers/specs/2026-12-04-form-submission-confirmation-design.md
const CONFIRM_LINK_BASE = 'https://www.sociedadastronomia.com/membership/confirm'
const CONFIRM_LINK_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000
const CONFIRM_LIMIT_PER_EMAIL = 3
const CONFIRM_LIMIT_GLOBAL = 50
const CONFIRM_LIMIT_WINDOW_MS = 24 * 60 * 60 * 1000
const CONFIRM_LIMIT_ALERT_PROPERTY = 'CONFIRM_LIMIT_ALERT_AT'
const CONFIRM_SEND_LOG_PROPERTY = 'CONFIRM_SEND_LOG'
const CONFIRM_STATUS = Object.freeze({
  PENDING: 'PENDING',
  CONFIRMED: 'CONFIRMED',
  CONFIRMED_FAILED: 'CONFIRMED_FAILED',
  EXPIRED: 'EXPIRED',
  SUPERSEDED: 'SUPERSEDED',
  INVALID: 'INVALID',
  RATE_LIMITED: 'RATE_LIMITED',
})
const CONFIRM_COLUMNS = [
  'confirm_status',
  'confirm_token_hash',
  'confirm_sent_at',
  'confirmed_at',
  'processed_at',
]
// The one-off trigger that processes confirmed rows after the confirm call returns.
const CONFIRMED_SUBMISSIONS_HANDLER = 'onConfirmedSubmissions'
const CONFIRMED_SUBMISSIONS_DELAY_MS = 1000
const RAW_EMAIL_COLUMN = 6 // Same fixed position that extractUserData uses
// #endregion

// #region Entry Points - Real
function setupServices(services) {
  logger = services.logger || Logger
  workspaceDirectory = services.workspaceDirectory || WorkspaceDirectory
  gmailApp = services.gmailApp || GmailApp
  driveApp = services.driveApp || DriveApp
  utilities = services.utilities || Utilities
  documentApp = services.documentApp || DocumentApp
  lockService = services.lockService || LockService
  scriptApp = services.scriptApp || ScriptApp
  propertiesService = services.propertiesService || PropertiesService
  spreadsheetApp = services.spreadsheetApp || SpreadsheetApp
  if (typeof services.NOTIFICATION_EMAIL === 'string') {
    NOTIFICATION_EMAIL = services.NOTIFICATION_EMAIL
  } else {
    NOTIFICATION_EMAIL =
      PropertiesService.getScriptProperties().getProperty('NOTIFICATION_EMAIL') || ''
  }
  if (typeof services.CC_EMAIL === 'string') {
    CC_EMAIL = services.CC_EMAIL
  } else {
    CC_EMAIL = PropertiesService.getScriptProperties().getProperty('CC_EMAIL') || ''
  }
  if (typeof services.BCC_EMAIL === 'string') {
    BCC_EMAIL = services.BCC_EMAIL
  } else {
    BCC_EMAIL = PropertiesService.getScriptProperties().getProperty('BCC_EMAIL') || ''
  }
  if (typeof services.MEMBERSHIP_CERTIFICATE_TEMPLATE_ID === 'string') {
    MEMBERSHIP_CERTIFICATE_TEMPLATE_ID = services.MEMBERSHIP_CERTIFICATE_TEMPLATE_ID
  } else {
    MEMBERSHIP_CERTIFICATE_TEMPLATE_ID =
      PropertiesService.getScriptProperties().getProperty('MEMBERSHIP_CERTIFICATE_TEMPLATE_ID') ||
      ''
  }
  if (typeof services.WELCOME_LETTER_TEMPLATE_ID === 'string') {
    WELCOME_LETTER_TEMPLATE_ID = services.WELCOME_LETTER_TEMPLATE_ID
  } else {
    WELCOME_LETTER_TEMPLATE_ID =
      PropertiesService.getScriptProperties().getProperty('WELCOME_LETTER_TEMPLATE_ID') || ''
  }
  if (typeof services.SPREADSHEET_ID === 'string') {
    SPREADSHEET_ID = services.SPREADSHEET_ID
  } else {
    SPREADSHEET_ID = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID') || ''
  }
}

function jsonResponse(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(
    ContentService.MimeType.JSON
  )
}

function doPost(e) {
  try {
    const payload = JSON.parse(e.postData.contents)

    // Verify shared secret from Script Properties
    const expectedSecret = PropertiesService.getScriptProperties().getProperty('WEB_APP_SECRET')
    if (!expectedSecret || payload.secret !== expectedSecret) {
      return jsonResponse({ success: false, error: 'Unauthorized' })
    }

    switch (payload.action) {
      case 'scan':
        return handleScanAction()
      case 'scan_status':
        return handleScanStatusAction()
      case 'manual_payment':
        return handleManualPaymentAction(payload.data)
      case 'notify_photo_upload':
        return handlePhotoUploadedAction(payload.data)
      case 'create_workspace_account':
        return handleCreateWorkspaceAccountAction(payload.data)
      case 'list_group_members':
        return handleListGroupMembersAction(payload.data)
      case 'update_group_members':
        return handleUpdateGroupMembersAction(payload.data)
      case 'get_submission':
        return handleGetSubmissionAction(payload.data)
      case 'confirm_submission':
        return handleConfirmSubmissionAction(payload.data)
      default:
        return jsonResponse({ success: false, error: 'Unknown action: ' + payload.action })
    }
  } catch (err) {
    return jsonResponse({ success: false, error: err.message || 'Unknown error' })
  }
}

function handleScanAction() {
  const lock = LockService.getScriptLock()
  const acquired = lock.tryLock(0)
  if (!acquired) {
    return jsonResponse({
      success: false,
      error: 'SCAN_IN_PROGRESS',
      message: 'A scan is already running. Please wait.',
    })
  }

  try {
    setupServices({})
    handleNewMemberships(null)
    const logOutput = Logger.getLog()
    return jsonResponse({
      success: true,
      message: 'Scan completed',
      log: logOutput,
    })
  } catch (err) {
    return jsonResponse({
      success: false,
      error: 'Scan failed: ' + err.message,
      log: Logger.getLog(),
    })
  } finally {
    lock.releaseLock()
  }
}

function handleScanStatusAction() {
  const lock = LockService.getScriptLock()
  const acquired = lock.tryLock(0)
  if (acquired) {
    lock.releaseLock()
    return jsonResponse({ success: true, scanning: false })
  }
  return jsonResponse({ success: true, scanning: true })
}

function handlePhotoUploadedAction(data) {
  if (!data || !data.memberName) {
    return jsonResponse({ success: false, error: 'Missing required field: memberName' })
  }

  // Initialize gmailApp + NOTIFICATION_EMAIL for sendTemplatedEmail.
  setupServices({})

  const isFirstUpload = data.isFirstUpload === true
  const subject = isFirstUpload
    ? 'New member profile photo uploaded'
    : 'Member profile photo updated'

  const result = sendTemplatedEmail(
    'PHOTO_UPLOADED',
    { memberName: data.memberName, isFirstUpload: isFirstUpload },
    { subject: subject }
  )

  return jsonResponse(result.success ? { success: true } : { success: false, error: result.error })
}

function handleManualPaymentAction(data) {
  if (!data || !data.email || data.amount == null || !data.date || !data.payment_type) {
    return jsonResponse({
      success: false,
      error: 'Missing required fields: email, amount, date, payment_type',
    })
  }

  const lock = LockService.getScriptLock()
  if (!lock.tryLock(10000)) {
    return jsonResponse({ success: false, error: 'OPERATION_IN_PROGRESS' })
  }

  try {
    setupServices({})
    const spreadsheet = SpreadsheetApp.openById(SPREADSHEET_ID)
    const manualSheet = spreadsheet.getSheetByName('MANUAL_PAYMENTS')
    if (!manualSheet) {
      return jsonResponse({ success: false, error: 'MANUAL_PAYMENTS sheet not found' })
    }

    // Insert row: columns are E-mail, Telefono, amount, date, payment_type, notes
    manualSheet.appendRow([
      data.email,
      data.phone || '',
      data.amount,
      data.date,
      data.payment_type,
      data.notes || '',
    ])

    const insertedRow = manualSheet.getLastRow()

    // Set global and process
    MANUAL_PAYMENT_ROW_NUMBER = insertedRow
    try {
      manual_processManualPaymentRow()
      return jsonResponse({
        success: true,
        message: 'Manual payment processed',
        rowNumber: insertedRow,
        log: Logger.getLog(),
      })
    } catch (processingError) {
      // Cleanup: delete the inserted row on processing failure
      manualSheet.deleteRow(insertedRow)
      return jsonResponse({
        success: false,
        error: 'Processing failed: ' + processingError.message,
        cleanup: true,
        log: Logger.getLog(),
      })
    }
  } catch (err) {
    return jsonResponse({
      success: false,
      error: 'Manual payment failed: ' + err.message,
    })
  } finally {
    lock.releaseLock()
  }
}

function handleCreateWorkspaceAccountAction(data) {
  if (!data || !data.email || !data.firstName || !data.lastName || !data.sacEmail) {
    return jsonResponse({
      success: false,
      error: 'Missing required fields: email, firstName, lastName, sacEmail',
    })
  }

  const lock = LockService.getScriptLock()
  if (!lock.tryLock(10000)) {
    return jsonResponse({ success: false, error: 'OPERATION_IN_PROGRESS' })
  }

  try {
    setupServices({})
    logger.log(
      `create_workspace_account: ${data.firstName} ${data.lastName} → ${data.sacEmail} (sendWelcome=${data.sendWelcome}, sendCredentials=${data.sendCredentials})`
    )
    const spreadsheet = SpreadsheetApp.openById(SPREADSHEET_ID)

    // Generate password
    const passwordData = generatePassword()

    // Build userData from request data
    const userData = {
      firstName: data.firstName,
      initial: data.initial || '',
      lastName: data.lastName,
      slastName: data.slastName || '',
      email: data.email,
      phone: data.phone || '',
    }

    // Create workspace user with admin-selected sacEmail (skip availability check)
    const user = createWorkspaceUser(userData, data.sacEmail, passwordData)
    if (!user) {
      return jsonResponse({
        success: false,
        error: 'Error al crear usuario de Workspace',
      })
    }

    const accountResult = {
      success: true,
      email: data.sacEmail,
      password: passwordData.plainPassword,
      userData: userData,
    }

    // Add user to group (log but don't fail)
    const groupResult = addUserToGroup(accountResult)
    if (!groupResult.success) {
      logger.log(`Failed to add user to group: ${groupResult.error}`)
    }

    // Send welcome email with certificate and letter (only if sendWelcome is explicitly true)
    if (data.sendWelcome === true) {
      const welcomeResult = sendWelcomeEmail(accountResult)
      if (!welcomeResult.success) {
        logger.log(`Failed to send welcome email: ${welcomeResult.error}`)
      }
    } else {
      logger.log(`Skipping welcome email for ${data.sacEmail} (sendWelcome=false)`)
    }

    // Send credentials email to personal email (only if sendCredentials is explicitly true)
    if (data.sendCredentials === true) {
      try {
        const fullLastName = [data.lastName, data.slastName].filter(Boolean).join(' ')
        const subject = 'Tu cuenta SAC / Your SAC account'
        const body =
          `Hola ${data.firstName} ${fullLastName},\n\n` +
          `Se ha creado tu cuenta de la Sociedad de Astronomía del Caribe.\n` +
          `Correo (SAC): ${data.sacEmail}\n` +
          `Contraseña temporera: ${passwordData.plainPassword}\n\n` +
          `Primeros pasos:\n` +
          `1) Entra a https://mail.google.com\n` +
          `2) Accede con tu correo SAC y la contraseña temporera\n` +
          `3) El sistema te pedirá cambiarla en el primer inicio de sesión\n\n` +
          `Gracias.\n\n` +
          `— SAC`
        const options = {}
        if (CC_EMAIL) options.cc = CC_EMAIL
        if (BCC_EMAIL) options.bcc = BCC_EMAIL
        gmailApp.sendEmail(data.email, subject, body, options)
        logger.log(`Credentials email sent to ${data.email} for account ${data.sacEmail}`)
      } catch (e) {
        logger.log(`Failed to send credentials email: ${e.message}`)
      }
    } else {
      logger.log(`Skipping credentials email for ${data.sacEmail} (sendCredentials=false)`)
    }

    // Send profile setup nudge to personal email
    if (SEND_PROFILE_SETUP_NUDGE) {
      const nudgeResult = sendTemplatedEmail('PROFILE_SETUP_NUDGE', {
        firstName: data.firstName,
        personalEmail: data.email,
      })
      if (!nudgeResult.success) {
        logger.log(`Failed to send profile setup nudge: ${nudgeResult.error}`)
      }
    } else {
      logger.log(`Profile setup nudge skipped for ${data.email} (SEND_PROFILE_SETUP_NUDGE=false)`)
    }

    // Update CLEAN sheet: find member by personal email, set sac_email and created_at
    const cleanSheet = spreadsheet.getSheetByName('CLEAN')
    if (cleanSheet) {
      const cleanHeaders = cleanSheet.getRange(1, 1, 1, cleanSheet.getLastColumn()).getValues()[0]
      const emailColIndex = cleanHeaders.indexOf('E-mail')

      if (emailColIndex !== -1) {
        const normalizedEmail = data.email.trim().toLowerCase()
        const matchedRow = findMatchingEmailRow(cleanSheet, emailColIndex, normalizedEmail)

        if (matchedRow !== -1) {
          // Update sac_email column
          let sacEmailCol = cleanHeaders.indexOf('sac_email')
          if (sacEmailCol === -1) {
            const lastCol = cleanSheet.getLastColumn()
            cleanSheet.insertColumnAfter(lastCol)
            const newCol = lastCol + 1
            cleanSheet.getRange(1, newCol).setValue('sac_email')
            sacEmailCol = newCol - 1
          }
          cleanSheet.getRange(matchedRow, sacEmailCol + 1).setValue(data.sacEmail)

          // Update created_at column
          const createdAtIndex = cleanHeaders.indexOf('created_at')
          if (createdAtIndex !== -1) {
            cleanSheet.getRange(matchedRow, createdAtIndex + 1).setValue(new Date())
          }

          logger.log(`Updated CLEAN sheet for ${normalizedEmail}: sac_email=${data.sacEmail}`)
        } else {
          logger.log(`Member ${data.email} not found in CLEAN sheet`)
        }
      }
    }

    return jsonResponse({
      success: true,
      sacEmail: data.sacEmail,
      message: 'Cuenta creada exitosamente',
    })
  } catch (err) {
    return jsonResponse({
      success: false,
      error: 'Error al crear cuenta: ' + err.message,
    })
  } finally {
    lock.releaseLock()
  }
}

function handleListGroupMembersAction(data) {
  if (!data || !Array.isArray(data.groups) || data.groups.length === 0) {
    return jsonResponse({ success: false, error: 'Missing required field: groups' })
  }

  setupServices({})

  try {
    const result = {}
    data.groups.forEach((group) => {
      const members = []
      let pageToken = null
      do {
        const options = { maxResults: 200 }
        if (pageToken) options.pageToken = pageToken
        const resp = workspaceDirectory.Members.list(group, options)
        const page = (resp && resp.members) || []
        page.forEach((m) => {
          members.push({
            email: m.email || '',
            role: m.role || 'MEMBER',
            type: m.type || 'USER',
          })
        })
        pageToken = resp ? resp.nextPageToken : null
      } while (pageToken)
      result[group] = members
    })
    return jsonResponse({ success: true, groups: result })
  } catch (e) {
    return jsonResponse({ success: false, error: 'list_group_members failed: ' + e.message })
  }
}

function handleUpdateGroupMembersAction(data) {
  if (!data || !data.group) {
    return jsonResponse({ success: false, error: 'Missing required field: group' })
  }

  setupServices({})

  const add = Array.isArray(data.add) ? data.add : []
  const remove = Array.isArray(data.remove) ? data.remove : []
  const added = []
  const removed = []
  const skipped = []
  const failed = []
  const resolved = []

  add.forEach((email) => {
    try {
      const inserted = workspaceDirectory.Members.insert({ email, role: 'MEMBER' }, data.group)
      added.push(email)
      // Google resolves the address to the target Google account and the group
      // lists the account's primary email — surface it when it differs so the
      // admin can fix the roster instead of chasing a phantom member.
      const actual = inserted && inserted.email ? String(inserted.email) : email
      if (actual.toLowerCase() !== String(email).toLowerCase()) {
        resolved.push({ requested: email, actual })
      }
    } catch (e) {
      // Idempotent: already a member counts as success
      if (e.message && e.message.includes('Member already exists')) {
        added.push(email)
      } else {
        failed.push({ email, op: 'add', error: e.message })
      }
    }
  })

  remove.forEach((email) => {
    try {
      // Safety: never remove a group OWNER, regardless of what the caller asks.
      let existing = null
      try {
        existing = workspaceDirectory.Members.get(data.group, email)
      } catch (e) {
        // Idempotent: not a member counts as success
        if (
          e.message &&
          (e.message.includes('Resource Not Found') || e.message.includes('notFound'))
        ) {
          removed.push(email)
          return
        }
        throw e
      }
      if (existing && String(existing.role || '').toUpperCase() === 'OWNER') {
        skipped.push({ email, reason: 'OWNER' })
        return
      }
      workspaceDirectory.Members.remove(data.group, email)
      removed.push(email)
    } catch (e) {
      failed.push({ email, op: 'remove', error: e.message })
    }
  })

  logger.log(
    'update_group_members ' +
      data.group +
      ': added=' +
      added.length +
      ', removed=' +
      removed.length +
      ', skipped=' +
      skipped.length +
      ', failed=' +
      failed.length
  )

  return jsonResponse({
    success: true,
    group: data.group,
    added,
    removed,
    skipped,
    failed,
    resolved,
  })
}

function onFormSubmit(e) {
  if (MAINTENANCE_MODE) {
    Logger.log('Maintenance mode active: onFormSubmit halted')
    return
  }
  handle_formIsSubmitted(e, {})
}

function onEdit(e) {
  if (MAINTENANCE_MODE) {
    Logger.log('Maintenance mode active: onEdit halted')
    return
  }
  handle_sheetIsEdited(e, {})
}

function onNewMemberships(e) {
  if (MAINTENANCE_MODE) {
    Logger.log('Maintenance mode active: onNewMemberships halted')
    return
  }
  handle_scheduledPaymentScan(e, {})
}

function onConfirmedSubmissions(e) {
  if (MAINTENANCE_MODE) {
    Logger.log('Maintenance mode active: onConfirmedSubmissions halted')
    return
  }
  handle_confirmedSubmissions(e, {})
}

function onChange(e) {
  if (MAINTENANCE_MODE) {
    Logger.log('Maintenance mode active: onChange halted')
    return
  }
  handle_sheetStructureChanged(e, {})
}

function handle_formIsSubmitted(e, services) {
  setupServices(services || {})
  try {
    return startSubmissionConfirmation(e.source, e.range.getSheet(), e.range.getRow())
  } catch (error) {
    logger.log(`Error in startSubmissionConfirmation: ${error.message}`)
    // sendTemplatedEmail catches its own errors, so this cannot throw.
    sendTemplatedEmail('SUBMISSION_CONFIRMATION_FLOW_FAILURE', {
      row: e && e.range ? e.range.getRow() : 'unknown',
      error: error.message,
    })
  }
}

function handle_sheetIsEdited(e, services) {
  setupServices(services || {})
  return routeOnEdit(e)
}

function handle_onEditRAW(e, services) {
  if (services) setupServices(services)
  if (isConfirmColumnsOnlyEdit(e.range)) {
    logger.log(`Edit of confirm columns in RAW row ${e.range.getRow()} ignored: row not processed`)
    return
  }
  return handleFormSubmission(e)
}

// An admin who changes the status or the hash of a suspect row must not merge
// it into CLEAN. Only an edit of a data column processes the row.
function isConfirmColumnsOnlyEdit(range) {
  const sheet = range.getSheet()
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0]
  const confirmCols = CONFIRM_COLUMNS.map((name) => findHeaderIndex(headers, name) + 1).filter(
    (col) => col > 0
  )
  const first = range.getColumn()
  const last = first + range.getNumColumns() - 1
  for (let col = first; col <= last; col++) {
    if (confirmCols.indexOf(col) === -1) return false
  }
  return true
}

function handle_onEditCLEAN(e, services) {
  if (services) setupServices(services)
  logger.log('Manual edit in CLEAN ignored by design')
}

function handle_onEditPAYMENTS(e, services) {
  if (services) setupServices(services)
  logger.log('Manual edit in PAYMENTS ignored by design')
}

function handle_scheduledPaymentScan(e, services) {
  setupServices(services || {})
  handleNewMemberships(e)
  // Safety net: process the confirmed rows that a failed trigger left behind.
  try {
    processConfirmedSubmissions(spreadsheetApp.openById(SPREADSHEET_ID))
  } catch (error) {
    logger.log(`Confirmed submissions not processed by the daily scan: ${error.message}`)
  }
}

// Runs from the one-off trigger that confirmSubmission schedules.
function handle_confirmedSubmissions(e, services) {
  setupServices(services || {})
  try {
    // Delete the trigger before the scan. A confirmation after this point
    // schedules a new trigger, so no confirmed row waits for the daily scan.
    scriptApp
      .getProjectTriggers()
      .filter((trigger) => trigger.getHandlerFunction() === CONFIRMED_SUBMISSIONS_HANDLER)
      .forEach((trigger) => scriptApp.deleteTrigger(trigger))
    processConfirmedSubmissions(spreadsheetApp.openById(SPREADSHEET_ID))
  } catch (error) {
    logger.log(`Error in handle_confirmedSubmissions: ${error.message}`)
    sendTemplatedEmail('CONFIRMED_SUBMISSIONS_RUN_FAILURE', { error: error.message })
  }
}

function routeOnEdit(e) {
  const sheet = e.range.getSheet()
  const sheetName = sheet.getName()

  switch (sheetName) {
    case 'RAW':
      return handle_onEditRAW(e)
    case 'PAYMENTS':
      return handle_onEditPAYMENTS(e)
    case 'CLEAN':
      return handle_onEditCLEAN(e)
    default:
      logger.log(`Unmanaged sheet event: ${sheetName}`)
      return
  }
}

function handle_sheetStructureChanged(e, services) {
  setupServices(services || {})
  if (!e || !e.changeType) {
    logger.log('Change event without changeType received')
    return
  }

  switch (e.changeType) {
    case 'REMOVE_ROW':
      handle_rowsRemoved(e)
      break
    default:
      logger.log(`Unmanaged change event type: ${e.changeType}`)
      break
  }
}

function handle_rowsRemoved(e) {
  const range = e.range
  if (!range) {
    logger.log('Row removal event received without range information')
    return
  }

  const sheet = range.getSheet()
  const sheetName = sheet.getName()
  if (!['RAW', 'CLEAN', 'PAYMENTS'].includes(sheetName)) {
    logger.log(`Row removal ignored on sheet: ${sheetName}`)
    return
  }

  const actor = getActiveUserEmail() || '[unknown]'
  logger.log(`${sheetName} row(s) deleted by ${actor}`)
}
// #endregion

// #region Process Payment Emails
function handleNewMemberships(e) {
  // ATH Movil emails (subject contains "paid")
  const athQuery = `from:${EMAIL_FILTER_SENDER} to:${EMAIL_FILTER_RECEIVER} subject:${EMAIL_FILTER_SUBJECT_CONTAINS} newer_than:${EMAIL_SEARCH_WINDOW_DAYS}d`

  // PayPal payment emails (subject contains "payment received from")
  const paypalQuery = `from:${EMAIL_FILTER_SENDER} to:${EMAIL_FILTER_RECEIVER} subject:"payment received from" newer_than:${EMAIL_SEARCH_WINDOW_DAYS}d`

  // PayPal donation emails (subject is "Notification of Donation Received")
  const paypalDonationQuery = `from:${EMAIL_FILTER_SENDER} to:${EMAIL_FILTER_RECEIVER} subject:"Notification of Donation Received" newer_than:${EMAIL_SEARCH_WINDOW_DAYS}d`

  // Process ATH Movil emails
  const athThreads = gmailApp.search(athQuery)
  athThreads.forEach((thread) => {
    const messages = thread.getMessages()
    messages.forEach(processPaymentEmail)
  })

  // Process PayPal payment emails
  const paypalThreads = gmailApp.search(paypalQuery)
  paypalThreads.forEach((thread) => {
    const messages = thread.getMessages()
    messages.forEach(processPaymentEmail)
  })

  // Process PayPal donation emails
  const paypalDonationThreads = gmailApp.search(paypalDonationQuery)
  paypalDonationThreads.forEach((thread) => {
    const messages = thread.getMessages()
    messages.forEach(processPaymentEmail)
  })
}

function processPaymentEmail(msg) {
  // 1. Detect payment service and extract data with appropriate parser
  const serviceType = detectPaymentService(msg)
  let paymentData

  if (serviceType === 'paypal') {
    paymentData = extractPayPalPaymentData(msg)
  } else if (serviceType === 'paypal_donation') {
    paymentData = extractPayPalDonationData(msg)
  } else if (serviceType === 'ath_movil') {
    paymentData = extractPaymentData(msg)
  } else {
    logger.log(`Unknown payment service type for message: ${msg.getId()}`)
    return
  }

  // 2. Check if we already registered this payment in PAYMENTS sheet
  const spreadsheet = SpreadsheetApp.openById(SPREADSHEET_ID)
  const paymentsSheet = spreadsheet.getSheetByName('PAYMENTS')

  if (!paymentsSheet) {
    logger.log('PAYMENTS sheet not found')
    return
  }

  // Check if payment already exists by message_id
  const existingPayment = findExistingPayment(paymentsSheet, paymentData.message_id)

  // 3. If we already registered this payment, skip
  if (existingPayment) {
    logger.log(`Payment already registered for message_id: ${paymentData.message_id}`)
    return
  }

  // 4. Find matching user in CLEAN sheet
  const cleanSheet = spreadsheet.getSheetByName('CLEAN')
  if (!cleanSheet) {
    logger.log('CLEAN sheet not found')
    return
  }

  // Get email column index in CLEAN sheet
  const cleanHeaders = cleanSheet.getRange(1, 1, 1, cleanSheet.getLastColumn()).getValues()[0]
  const emailColIndex = cleanHeaders.indexOf('E-mail')
  const phoneColIndex = findPhoneColumnIndex(cleanHeaders)

  if (emailColIndex === -1 && phoneColIndex === -1) {
    logger.log('Neither E-mail nor phone column found in CLEAN sheet')
    return
  }

  let matchedRow = -1
  const emailToMatch = normalizeEmail(paymentData.sender_email)
  if (emailColIndex !== -1 && emailToMatch) {
    matchedRow = findMatchingEmailRow(cleanSheet, emailColIndex, emailToMatch)
  }

  if (matchedRow === -1 && phoneColIndex !== -1) {
    const phoneToMatch = normalizePhone(paymentData.sender_phone)
    if (phoneToMatch) {
      matchedRow = findMatchingPhoneRow(cleanSheet, phoneColIndex, phoneToMatch)
    }
  }

  let matchStatus = 'UNMATCHED_NO_USER'
  if (matchedRow !== -1) {
    const amountNumber = Number(paymentData.amount)
    const createdAtIndex = cleanHeaders.indexOf('created_at')
    const createdAtValue =
      createdAtIndex !== -1 ? cleanSheet.getRange(matchedRow, createdAtIndex + 1).getValue() : ''
    if (createdAtValue || amountNumber !== MEMBERSHIP_FEE) {
      matchStatus = 'MATCHED_OTHER_PAYMENT'
    } else {
      matchStatus = 'MATCHED_MEMBERSHIP_PAYMENT'
    }
  }

  paymentData.match_status = matchStatus

  insertPaymentRecord(paymentsSheet, paymentData)
  logger.log(`Payment registered for ${paymentData.sender_email} - Amount: $${paymentData.amount}`)

  if (matchedRow === -1) {
    const phoneDetails = paymentData.sender_phone ? ` or phone ${paymentData.sender_phone}` : ''
    logger.log(`No matching user found for email ${paymentData.sender_email}${phoneDetails}`)
    const emailResult = sendTemplatedEmail('PAYMENT_NO_USER', paymentData)
    if (!emailResult.success) {
      logger.log(`Failed to send payment no user notification: ${emailResult.error}`)
    }
    return
  }

  if (matchStatus === 'MATCHED_OTHER_PAYMENT') {
    logger.log(`Skipping onboarding for ${paymentData.sender_email}; payment marked as other.`)
    return
  }

  // 7. Handle Payment Recorded
  const row = paymentsSheet.getLastRow()
  handlePaymentRecorded(paymentsSheet, cleanSheet, row)
}

function findExistingPayment(paymentsSheet, messageId) {
  // Defensive: ensure sheet is provided (hard fail: this sheet must exist)
  if (!paymentsSheet || typeof paymentsSheet.getDataRange !== 'function') {
    throw new Error('findExistingPayment: PAYMENTS sheet is not available')
  }
  // Get all data from payments sheet
  const data = paymentsSheet.getDataRange().getValues()

  // Find message_id column (or use a predefined column index)
  // Assuming message_id is stored in a column, find which one
  const headers = data[0]
  let messageIdColIndex = headers.indexOf('message_id')

  if (messageIdColIndex === -1) {
    // If no message_id column exists, we can't check for duplicates
    logger.log('No message_id column found in PAYMENTS sheet')
    return false
  }

  // Check each row for matching message_id
  for (let i = 1; i < data.length; i++) {
    if (data[i][messageIdColIndex] === messageId) {
      return true
    }
  }

  return false
}

function insertPaymentRecord(paymentsSheet, paymentData) {
  // Get headers to know the column order
  const headers = paymentsSheet.getRange(1, 1, 1, paymentsSheet.getLastColumn()).getValues()[0]

  // Create a new row array matching the headers
  const newRow = []

  // Map payment data to columns based on headers
  headers.forEach((header) => {
    switch (header.toLowerCase()) {
      case 'timestamp':
      case 'fecha':
        newRow.push(new Date())
        break
      case 'amount':
      case 'monto':
      case 'cantidad':
        newRow.push(paymentData.amount)
        break
      case 'sender name':
      case 'sender_name':
      case 'nombre':
        newRow.push(paymentData.sender_name)
        break
      case 'sender phone':
      case 'sender_phone':
      case 'teléfono':
      case 'telefono':
        newRow.push(paymentData.sender_phone)
        break
      case 'sender email':
      case 'sender_email':
      case 'e-mail':
      case 'email':
        newRow.push(paymentData.sender_email)
        break
      case 'payment date':
      case 'payment_date':
      case 'fecha de pago':
        newRow.push(paymentData.payment_date)
        break
      case 'payment time':
      case 'payment_time':
      case 'hora':
        newRow.push(paymentData.payment_time)
        break
      case 'payment datetime':
      case 'payment_datetime':
        newRow.push(paymentData.payment_datetime)
        break
      case 'message':
      case 'payment_message':
      case 'mensaje':
        newRow.push(paymentData.payment_message)
        break
      case 'recipient':
      case 'recipient_name':
        newRow.push(paymentData.recipient_name)
        break
      case 'email subject':
      case 'email_subject':
        newRow.push(paymentData.email_subject)
        break
      case 'email date':
      case 'email_date':
        newRow.push(paymentData.email_date)
        break
      case 'email from':
      case 'email_from':
        newRow.push(paymentData.email_from)
        break
      case 'email to':
      case 'email_to':
        newRow.push(paymentData.email_to)
        break
      case 'original sender':
      case 'original_sender':
        newRow.push(paymentData.original_sender)
        break
      case 'return path':
      case 'return_path':
        newRow.push(paymentData.return_path)
        break
      case 'payment service':
      case 'payment_service':
      case 'servicio':
        newRow.push(paymentData.payment_service)
        break
      case 'service provider':
      case 'service_provider':
      case 'proveedor':
        newRow.push(paymentData.service_provider)
        break
      case 'match status':
      case 'match_status':
      case 'status':
        newRow.push(paymentData.match_status || '')
        break
      case 'message id':
      case 'message_id':
        newRow.push(paymentData.message_id)
        break
      default:
        // For any unmatched columns, add empty value
        newRow.push('')
    }
  })

  // Append the new row to the sheet
  paymentsSheet.appendRow(newRow)
}

// True only if the address domain is `domain` or a subdomain of it.
// "info@evertecinc.com.attacker.net" and "info@notevertecinc.com" are refused.
function senderDomainMatches(sender, domain) {
  const text = String(sender || '')
    .trim()
    .toLowerCase()
  const angle = text.match(/<([^>]+)>/)
  const address = angle ? angle[1].trim() : text
  const at = address.lastIndexOf('@')
  if (at === -1) return false
  const host = address.slice(at + 1)
  return host === domain || host.endsWith('.' + domain)
}

function detectPaymentService(msg) {
  const subject = msg.getSubject().toLowerCase()
  const raw = msg.getRawContent()

  // Extract original sender from X-Original-Sender header (set by Google Groups for forwarded emails)
  // Use ^ with multiline flag to match header at line start, avoiding DKIM signature h= fields
  const originalMatch = raw.match(/^X-Original-Sender:\s*([^\r\n]+)/im)
  const original_sender = originalMatch ? originalMatch[1].trim().toLowerCase() : ''

  // PayPal: verify both subject AND sender (service@paypal.com)
  if (subject.includes('payment received from')) {
    if (senderDomainMatches(original_sender, 'paypal.com')) {
      return 'paypal'
    }
    // Subject matches but sender doesn't - potential spoofing attempt
    logger.log(
      `Suspicious email: PayPal subject but X-Original-Sender is ${original_sender || 'missing'}`
    )
    return 'unknown'
  }

  // PayPal donation notification
  if (subject.includes('notification of donation received')) {
    if (senderDomainMatches(original_sender, 'paypal.com')) {
      return 'paypal_donation'
    }
    logger.log(
      `Suspicious email: PayPal donation subject but X-Original-Sender is ${original_sender || 'missing'}`
    )
    return 'unknown'
  }

  // ATH Movil: verify both subject AND sender (info@notifications.evertecinc.com)
  // Support both English ("paid") and Spanish ("pagó" / "pago") subject formats
  if (subject.includes('paid') || subject.includes('pagó') || subject.includes('pago')) {
    if (senderDomainMatches(original_sender, 'evertecinc.com')) {
      return 'ath_movil'
    }
    // Subject matches but sender doesn't - potential spoofing attempt
    logger.log(
      `Suspicious email: ATH subject but X-Original-Sender is ${original_sender || 'missing'}`
    )
    return 'unknown'
  }

  return 'unknown'
}

function extractPaymentData(msg) {
  // Pull raw parts
  const message_id = msg.getId()
  const body = msg.getBody()
  const raw = msg.getRawContent()
  // amount — supports English "Amount" and Spanish "Cantidad"
  const amountMatch = body.match(/<b>(?:Amount|Cantidad):<\/b>\s*\$([0-9.,]+)/i)
  const amount = amountMatch ? amountMatch[1] : ''
  // sender name & phone — supports English "From" and Spanish "Desde"
  const fromMatch = body.match(/<b>(?:From|Desde):<\/b>\s*([^<\-]+)-\s*([^<]+)/i)
  const sender_name = fromMatch ? fromMatch[1].trim() : ''
  const sender_phone = fromMatch ? fromMatch[2].trim() : ''
  // sender email
  const emailMatch = body.match(/<b>Email:<\/b>\s*([^<]+)/i)
  const sender_email = emailMatch ? emailMatch[1].trim() : ''
  // date & time — supports English "Date" and Spanish "Fecha"
  const dateMatch = body.match(/<b>(?:Date|Fecha):<\/b>\s*([^<]+)/i)
  let payment_date = '',
    payment_time = '',
    payment_datetime = null
  if (dateMatch) {
    const dateStr = dateMatch[1].trim()
    const parts = dateStr.split(',')
    payment_date = parts[0].trim()
    payment_time = parts[1] ? parts[1].trim() : ''
    payment_datetime = new Date(dateStr)
  }
  // message body — supports English "Message" and Spanish "Mensaje"
  const messageMatch = body.match(/<b>(?:Message|Mensaje):<\/b>\s*([^<]*)/i)
  const payment_message = messageMatch ? messageMatch[1].trim() : ''
  // recipient sign-off
  const recipientMatch = body.match(/<b>([^<]+)<\/b>\s*<br\s*\/>/i)
  const recipient_name = recipientMatch ? recipientMatch[1] : ''
  // email headers
  const email_subject = msg.getSubject()
  const email_date = msg.getDate()
  const email_from = msg.getFrom()
  const email_to = msg.getTo()
  // original sender & return-path from raw headers
  const originalMatch = raw.match(/Original-Sender:\s*([^\r\n]+)/i)
  const original_sender = originalMatch ? originalMatch[1].trim() : ''
  const returnMatch = raw.match(/Return-Path:\s*<([^>]+)>/i)
  const return_path = returnMatch ? returnMatch[1] : ''
  // service info
  const payment_service = recipient_name
  const providerMatch = body.match(/Copyright[\s\S]*?©\s*\d{4}\s*([^.<]+)/i)
  const service_provider = providerMatch ? providerMatch[1].trim() : ''

  return {
    message_id,
    amount,
    sender_name,
    sender_phone,
    sender_email,
    payment_date,
    payment_time,
    payment_datetime,
    payment_message,
    recipient_name,
    email_subject,
    email_date,
    email_from,
    email_to,
    original_sender,
    return_path,
    payment_service,
    service_provider,
  }
}

function extractPayPalPaymentData(msg) {
  // Pull raw parts (same as ATH Movil)
  const message_id = msg.getId()
  const body = msg.getBody()
  const raw = msg.getRawContent()

  // Amount: "payment of $25.00 USD" or fallback "$25.00 USD"
  let amountMatch = body.match(/payment of \$([0-9.,]+)\s*USD/i)
  if (!amountMatch) {
    amountMatch = body.match(/\$([0-9.,]+)\s*USD/i)
  }
  const amount = amountMatch ? amountMatch[1] : ''

  // Transaction ID: look for alphanumeric ID after "<b>Transaction ID</b>"
  const txIdMatch = body.match(/<b>Transaction ID<\/b>[\s\S]*?([A-Z0-9]{10,})/i)
  const transaction_id = txIdMatch ? txIdMatch[1] : ''

  // Transaction date: "Jan 25, 2026 14:57:02 PST"
  const txDateMatch = body.match(
    /<b>Transaction date<\/b>[\s\S]*?(\w{3}\s+\d{1,2},\s+\d{4}\s+\d{1,2}:\d{2}:\d{2}\s+\w+)/i
  )
  let payment_date = '',
    payment_time = '',
    payment_datetime = null
  if (txDateMatch) {
    const dateStr = txDateMatch[1].trim()
    // Parse "Jan 25, 2026 14:57:02 PST" into date and time parts
    const dateTimeParts = dateStr.match(/(\w{3}\s+\d{1,2},\s+\d{4})\s+(\d{1,2}:\d{2}:\d{2}\s+\w+)/)
    if (dateTimeParts) {
      payment_date = dateTimeParts[1]
      payment_time = dateTimeParts[2]
    } else {
      payment_date = dateStr
    }
    // Create Date object (JavaScript can parse this format)
    payment_datetime = new Date(dateStr)
  }

  // Buyer information: name and email on separate lines after "<b>Buyer information</b>"
  // PayPal wraps values in <span> tags: <br /><span>NAME<br/></span><span>EMAIL<br/></span>
  // Also handle older format without <span>: <br /> NAME <br /> EMAIL
  const buyerMatch = body.match(
    /<b>Buyer information<\/b>[\s\S]*?<br\s*\/?>\s*(?:<span>)?\s*([^<]+?)(?:<br\s*\/?>)?(?:<\/span>)?\s*(?:<span>)?\s*([^<]+@[^<\s]+)/i
  )
  const sender_name = buyerMatch ? buyerMatch[1].trim() : ''
  const sender_email = buyerMatch ? buyerMatch[2].trim() : ''

  // PayPal has no phone number in payment emails
  const sender_phone = ''

  // Instructions from buyer (message)
  // PayPal wraps in <span> tags: <br /><span>MESSAGE</span>
  // Also handle older format without <span>: <br /> MESSAGE
  const messageMatch = body.match(
    /<b>Instructions from buyer<\/b>[\s\S]*?<br\s*\/?>\s*(?:<span>)?\s*([^<]+)/i
  )
  const payment_message = messageMatch ? messageMatch[1].trim() : ''

  // Recipient name (not used for PayPal, but included for compatibility)
  const recipient_name = ''

  // Email headers (same as ATH Movil)
  const email_subject = msg.getSubject()
  const email_date = msg.getDate()
  const email_from = msg.getFrom()
  const email_to = msg.getTo()

  // Original sender & return-path from raw headers
  const originalMatch = raw.match(/Original-Sender:\s*([^\r\n]+)/i)
  const original_sender = originalMatch ? originalMatch[1].trim() : ''
  const returnMatch = raw.match(/Return-Path:\s*<([^>]+)>/i)
  const return_path = returnMatch ? returnMatch[1] : ''

  // Service info (hardcoded for PayPal)
  const payment_service = 'PayPal'
  const service_provider = 'PayPal, Inc.'

  return {
    message_id,
    amount,
    sender_name,
    sender_phone,
    sender_email,
    payment_date,
    payment_time,
    payment_datetime,
    payment_message,
    recipient_name,
    email_subject,
    email_date,
    email_from,
    email_to,
    original_sender,
    return_path,
    payment_service,
    service_provider,
    transaction_id,
  }
}

function extractPayPalDonationData(msg) {
  const message_id = msg.getId()
  const body = msg.getBody()
  const raw = msg.getRawContent()

  // Amount: "you have received a donation of $50.00 USD"
  let amountMatch = body.match(/donation of \$([0-9.,]+)\s*USD/i)
  if (!amountMatch) amountMatch = body.match(/\$([0-9.,]+)\s*USD/i)
  const amount = amountMatch ? amountMatch[1] : ''

  // Sender email: "from none (abecker1@gmail.com)" — PayPal puts email in parens
  const donorMatch = body.match(/from\s+([^(]*)\(([^)]+@[^)]+)\)/i)
  const sender_name = donorMatch ? donorMatch[1].trim() : ''
  const sender_email = donorMatch ? donorMatch[2].trim() : ''

  // No phone in donation emails
  const sender_phone = ''

  // Confirmation number: store as payment_message since there's no transaction date field
  const confirmMatch = body.match(/<b>Confirmation number:<\/b>[\s\S]*?<span>([A-Z0-9]+)<\/span>/i)
  const confirmation_number = confirmMatch ? confirmMatch[1] : ''
  const payment_message = confirmation_number ? `Confirmation: ${confirmation_number}` : ''

  // Date: use email date since donation emails have no transaction date in body
  const emailDate = msg.getDate()
  const payment_datetime = emailDate
  const tz = typeof Session !== 'undefined' ? Session.getScriptTimeZone() : 'UTC'
  const payment_date =
    typeof Utilities !== 'undefined'
      ? Utilities.formatDate(emailDate, tz, 'yyyy-MM-dd')
      : emailDate.toISOString().slice(0, 10)
  const payment_time =
    typeof Utilities !== 'undefined'
      ? Utilities.formatDate(emailDate, tz, 'HH:mm:ss')
      : emailDate.toISOString().slice(11, 19)

  const email_subject = msg.getSubject()
  const email_date = emailDate
  const email_from = msg.getFrom()
  const email_to = msg.getTo()

  const originalMatch = raw.match(/^X-Original-Sender:\s*([^\r\n]+)/im)
  const original_sender = originalMatch ? originalMatch[1].trim() : ''
  const returnMatch = raw.match(/Return-Path:\s*<([^>]+)>/i)
  const return_path = returnMatch ? returnMatch[1] : ''

  return {
    message_id,
    amount,
    sender_name,
    sender_phone,
    sender_email,
    payment_date,
    payment_time,
    payment_datetime,
    payment_message,
    recipient_name: '',
    email_subject,
    email_date,
    email_from,
    email_to,
    original_sender,
    return_path,
    payment_service: 'PayPal Donation',
    service_provider: 'PayPal, Inc.',
    transaction_id: confirmation_number,
  }
}
// #endregion

// #region Payment Recorded
const MEMBERSHIP_FEE = 25
function handlePaymentRecorded(paymentsSheet, cleanSheet, row) {
  const senderEmail = paymentsSheet.getRange(row, 5).getValue()
  const sentAmount = paymentsSheet.getRange(row, 2).getValue()

  if (!senderEmail || !sentAmount || sentAmount < MEMBERSHIP_FEE) {
    logger.log(
      `Invalid payment record at row ${row}: senderEmail=${senderEmail}, sentAmount=${sentAmount}`
    )
    const emailResult = sendTemplatedEmail('PAYMENT_INVALID', {
      row,
      senderEmail,
      sentAmount,
      membershipFee: MEMBERSHIP_FEE,
    })
    if (!emailResult.success) {
      logger.log(`Failed to send invalid payment email: ${emailResult.error}`)
    }
    return
  }

  const paymentsHeaders = paymentsSheet
    .getRange(1, 1, 1, paymentsSheet.getLastColumn())
    .getValues()[0]
  const senderPhoneColIndex = findHeaderColumnIndex(paymentsHeaders, [
    'sender phone',
    'sender_phone',
    'senderphone',
    'teléfono',
    'telefono',
    'phone',
    'tel',
  ])
  let paymentPhone = null
  if (senderPhoneColIndex !== -1) {
    paymentPhone = paymentsSheet.getRange(row, senderPhoneColIndex + 1).getValue()
  }

  const messageIdColIndex = findHeaderColumnIndex(paymentsHeaders, [
    'message id',
    'message_id',
    'messageid',
  ])
  const messageId =
    messageIdColIndex !== -1 ? paymentsSheet.getRange(row, messageIdColIndex + 1).getValue() : ''

  processPaymentRecordContext({
    cleanSheet,
    paymentsSheet,
    paymentRow: row,
    senderEmail,
    sentAmount,
    senderPhone: normalizePhone(paymentPhone),
    senderPhoneRaw: paymentPhone,
    paymentMessage: `Payment row ${row}`,
    recipientName: '',
    emailSubject: '',
    emailFrom: '',
    emailTo: '',
    messageId,
    paymentService: 'Email',
    serviceProvider: '',
    logPrefix: `PAYMENTS row ${row}`,
    templateData: {
      sender_name: '',
      sender_email: senderEmail,
      sender_phone: normalizePhone(paymentPhone) || '',
      amount: Number(sentAmount),
      payment_date: '',
      payment_time: '',
      payment_message: `Payment row ${row}`,
      email_subject: '',
      email_from: '',
      email_to: '',
      message_id: messageId || '',
      payment_service: 'Email',
    },
  })
}

function findHeaderColumnIndex(headers, candidates) {
  for (let i = 0; i < headers.length; i++) {
    const normalized = String(headers[i] || '')
      .trim()
      .toLowerCase()
    if (candidates.includes(normalized)) {
      return i
    }
  }
  return -1
}

function setPaymentMatchStatus(paymentsSheet, paymentRow, status) {
  if (!paymentsSheet || !paymentRow) return false
  const headers = paymentsSheet.getRange(1, 1, 1, paymentsSheet.getLastColumn()).getValues()[0]
  const col = findHeaderColumnIndex(headers, ['match status', 'match_status', 'status'])
  if (col === -1) {
    return false
  }
  paymentsSheet.getRange(paymentRow, col + 1).setValue(status)
  return true
}

function processPaymentRecordContext(context) {
  const {
    cleanSheet,
    paymentsSheet,
    paymentRow,
    senderEmail,
    sentAmount,
    senderPhone,
    senderPhoneRaw,
    paymentDate,
    paymentTime,
    paymentMessage,
    recipientName,
    emailSubject,
    emailFrom,
    emailTo,
    messageId,
    paymentService,
    serviceProvider,
    logPrefix,
    templateData,
  } = context

  if (!cleanSheet) {
    logger.log('CLEAN sheet not found for payment processing')
    return
  }

  const cleanHeaders = cleanSheet.getRange(1, 1, 1, cleanSheet.getLastColumn()).getValues()[0]
  const emailColIndex = cleanHeaders.indexOf('E-mail')
  const phoneColIndex = findPhoneColumnIndex(cleanHeaders)

  if (emailColIndex === -1 && phoneColIndex === -1) {
    logger.log(`Neither E-mail nor phone column found in CLEAN sheet`)
    return
  }

  const normalizedAmount = Number(sentAmount)
  const normalizedEmail = normalizeEmail(senderEmail)
  let matchedRow = -1
  if (emailColIndex !== -1 && normalizedEmail) {
    matchedRow = findMatchingEmailRow(cleanSheet, emailColIndex, normalizedEmail)
  }

  let matchedPhone = ''
  if (matchedRow === -1 && phoneColIndex !== -1 && senderPhone) {
    matchedRow = findMatchingPhoneRow(cleanSheet, phoneColIndex, senderPhone)
    matchedPhone = senderPhoneRaw || senderPhone
  }

  let matchStatus = 'UNMATCHED_NO_USER'
  if (matchedRow !== -1) {
    const createdAtIndex = cleanHeaders.indexOf('created_at')
    const createdAtValue =
      createdAtIndex !== -1 ? cleanSheet.getRange(matchedRow, createdAtIndex + 1).getValue() : ''
    if (createdAtValue || normalizedAmount !== MEMBERSHIP_FEE) {
      matchStatus = 'MATCHED_OTHER_PAYMENT'
    } else {
      matchStatus = 'MATCHED_MEMBERSHIP_PAYMENT'
    }
  }

  const paymentTemplateData = templateData || {
    sender_name: recipientName || '',
    sender_email: senderEmail || '',
    sender_phone: senderPhone || '',
    amount: normalizedAmount,
    payment_date: paymentDate || '',
    payment_time: paymentTime || '',
    payment_message: paymentMessage || '',
    email_subject: emailSubject || '',
    email_from: emailFrom || '',
    email_to: emailTo || '',
    message_id: messageId || '',
    payment_service: paymentService || '',
    service_provider: serviceProvider || '',
  }

  if (matchedRow === -1) {
    const phoneDetails = matchedPhone ? ` or phone ${matchedPhone}` : ''
    logger.log(
      `${
        logPrefix || 'Payment'
      }: User with email ${senderEmail}${phoneDetails} not found in CLEAN sheet`
    )
    const emailResult = sendTemplatedEmail('PAYMENT_NO_USER', paymentTemplateData)
    if (!emailResult.success) {
      logger.log(`Failed to send payment no user notification: ${emailResult.error}`)
    }
    return
  }

  if (matchStatus === 'MATCHED_OTHER_PAYMENT') {
    logger.log(
      `${logPrefix || 'Payment'}: Skipping onboarding for ${senderEmail}; payment marked as other.`
    )
    return
  }

  const dataStatusIndex = cleanHeaders.indexOf('data_status')
  if (dataStatusIndex !== -1) {
    const rawStatus = cleanSheet.getRange(matchedRow, dataStatusIndex + 1).getValue()
    const normalizedStatus = String(rawStatus || '')
      .trim()
      .toUpperCase()
    if (normalizedStatus && normalizedStatus !== 'VALID') {
      const updated = setPaymentMatchStatus(paymentsSheet, paymentRow, 'UNMATCHED_USER_DIRTY')
      if (updated) {
        logger.log(
          `${
            logPrefix || 'Payment'
          }: flagged as UNMATCHED_USER_DIRTY due to user data_status=${normalizedStatus}`
        )
      } else {
        logger.log(`PAYMENTS match_status column not found; could not flag UNMATCHED_USER_DIRTY`)
      }
      return
    }
  }

  const caIndex = cleanHeaders.indexOf('created_at')
  if (caIndex !== -1) {
    const existingTimestamp = cleanSheet.getRange(matchedRow, caIndex + 1).getValue()
    if (existingTimestamp) {
      logger.log(`User with email ${senderEmail} already created at ${existingTimestamp}`)
      return
    }
  }

  const rowValues = cleanSheet.getRange(matchedRow, 1, 1, cleanHeaders.length).getValues()[0]
  const firstName = rowValues[2]
  const fullLastName = rowValues[4]
  const name = `${firstName} ${fullLastName}`.trim()
  const phone = normalizePhone(rowValues[6])

  logger.log(
    `${
      logPrefix || 'Payment'
    }: Processing payment for ${name} ${senderEmail} ${phone} ${sentAmount}`
  )

  const initial = rowValues[3]
  let lastName = ''
  let slastName = ''
  if (fullLastName) {
    const nameParts = fullLastName.split(/[\s-]/)
    lastName = nameParts[0] || ''
    slastName = nameParts[1] || ''
  }
  const userData = { firstName, initial, lastName, slastName, email: senderEmail, phone }
  const accountResult = createUserAccount(userData)
  if (!accountResult.success) {
    logger.log(`User creation failed: ${accountResult.error}`)
    const emailFailureResult = sendTemplatedEmail('EMAIL_CREATION_FAILURE', userData)
    if (!emailFailureResult.success) {
      logger.log(`Failed to send email creation failure notification: ${emailFailureResult.error}`)
    }
    return
  }

  const groupResult = addUserToGroup(accountResult)
  if (!groupResult.success) {
    logger.log(`Failed to add user to group: ${groupResult.error}`)
  }

  const welcomeResult = sendWelcomeEmail(accountResult)
  if (!welcomeResult.success) {
    logger.log(`Failed to send welcome email: ${welcomeResult.error}`)
  }

  try {
    const to = senderEmail
    if (to) {
      const subject = 'Tu cuenta SAC / Your SAC account'
      const body =
        `Hola ${firstName} ${fullLastName},\n\n` +
        `Se ha creado tu cuenta de la Sociedad de Astronomía del Caribe.\n` +
        `Correo (SAC): ${accountResult.email}\n` +
        `Contraseña temporera: ${accountResult.password}\n\n` +
        `Primeros pasos:\n` +
        `1) Entra a https://mail.google.com\n` +
        `2) Accede con tu correo SAC y la contraseña temporera\n` +
        `3) El sistema te pedirá cambiarla en el primer inicio de sesión\n\n` +
        `Gracias.\n\n` +
        `— SAC`
      const options = {}
      if (CC_EMAIL) options.cc = CC_EMAIL
      if (BCC_EMAIL) options.bcc = BCC_EMAIL
      gmailApp.sendEmail(to, subject, body, options)
      logger.log(`Credentials email sent to ${to} for new workspace account ${accountResult.email}`)
    }
  } catch (e) {
    logger.log(`Failed to send credentials email: ${e.message}`)
  }

  // Send profile setup nudge to personal email
  if (SEND_PROFILE_SETUP_NUDGE) {
    const nudgeResult = sendTemplatedEmail('PROFILE_SETUP_NUDGE', {
      firstName: firstName,
      personalEmail: senderEmail,
    })
    if (!nudgeResult.success) {
      logger.log(`Failed to send profile setup nudge: ${nudgeResult.error}`)
    }
  } else {
    logger.log(`Profile setup nudge skipped for ${senderEmail} (SEND_PROFILE_SETUP_NUDGE=false)`)
  }

  const adminSubject = `New user account created: ${accountResult.email}`
  const adminBody =
    `A new user account has been created for ${firstName} ${fullLastName}.\n` +
    `Account Email: ${accountResult.email}\n` +
    `Personal Email: ${senderEmail}\n` +
    `Phone: ${phone}`
  const adminRecipient = (NOTIFICATION_EMAIL || '').trim()
  if (adminRecipient) {
    gmailApp.sendEmail(adminRecipient, adminSubject, adminBody)
  } else {
    logger.log('Admin notification not sent: NOTIFICATION_EMAIL is not set')
  }

  const createdAtIndex = cleanHeaders.indexOf('created_at')
  if (createdAtIndex !== -1) {
    cleanSheet.getRange(matchedRow, createdAtIndex + 1).setValue(new Date())
  } else {
    logger.log('created_at column not found in CLEAN sheet')
  }

  let sacEmailCol = cleanHeaders.indexOf('sac_email')
  if (sacEmailCol === -1) {
    const lastCol = cleanSheet.getLastColumn()
    cleanSheet.insertColumnAfter(lastCol)
    const newCol = lastCol + 1
    cleanSheet.getRange(1, newCol).setValue('sac_email')
    sacEmailCol = newCol - 1
  }
  cleanSheet.getRange(matchedRow, sacEmailCol + 1).setValue(accountResult.email)
}

function createUserAccount(userData) {
  try {
    const sacEmail = createEmail(
      userData.firstName,
      userData.initial,
      userData.lastName,
      userData.slastName
    )

    if (!sacEmail) throw new Error('Email creation failed: No available combinations')

    const passwordData = generatePassword()

    const user = createWorkspaceUser(userData, sacEmail, passwordData)
    if (!user) {
      return { success: false, error: 'User creation failed' }
    }

    return {
      success: true,
      email: sacEmail,
      password: passwordData.plainPassword,
      userData: userData,
    }
  } catch (error) {
    return { success: false, error: error.message }
  }
}

function sanitizeNamePartForEmail(text) {
  if (!text) return ''
  const lower = String(text).trim().toLowerCase()
  // Remove diacritics (e.g., á -> a, ñ -> n) and strip non a-z characters
  const noDiacritics = lower.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  return noDiacritics.replace(/[^a-z]/g, '')
}

function getUserCreationDate(user) {
  try {
    if (!user) return null
    const candidates = [user.creationTime, user.createTime, user.creation_date]
    for (let i = 0; i < candidates.length; i++) {
      const v = candidates[i]
      if (!v) continue
      if (v instanceof Date) return v
      const asDate = new Date(v)
      if (!isNaN(asDate.getTime())) return asDate
    }
    return null
  } catch (e) {
    return null
  }
}

function generateEmailCandidates(parts, domain) {
  const fn = sanitizeNamePartForEmail(parts.firstName)
  const ini = sanitizeNamePartForEmail(parts.initial).charAt(0)
  const ln = sanitizeNamePartForEmail(parts.lastName)
  const sln = sanitizeNamePartForEmail(parts.slastName)

  const usernames = []
  if (fn && ln) usernames.push(`${fn}.${ln}`)
  if (fn && ln && sln) usernames.push(`${fn}.${ln}.${sln}`)
  if (fn && ini && ln) usernames.push(`${fn}.${ini}.${ln}`)
  if (fn && ini && ln && sln) usernames.push(`${fn}.${ini}.${ln}.${sln}`)

  return usernames.map((u) => `${u}${domain}`)
}

function createEmail(firstName, initial, lastName, slastName) {
  const domain = SAC_DOMAIN
  // Try different email combinations in order of preference using the single generator
  const emailCombinations = generateEmailCandidates(
    { firstName, initial, lastName, slastName },
    domain
  )

  for (const username of emailCombinations) {
    const sacEmail = String(username).includes('@') ? username : `${username}${domain}`
    if (!checkUserExists(sacEmail)) {
      logger.log(`Unique email created: ${sacEmail}`)
      return sacEmail
    }
    logger.log(`User ${sacEmail} already exists. Trying next combination.`)
  }

  // No available combinations found
  logger.log(`All email combinations exist. Manual review needed.`)
  return null
}

function checkUserExists(sacEmail) {
  try {
    const user = workspaceDirectory.Users.get(sacEmail)
    if (!user || !user.primaryEmail) {
      throw new Error('Resource Not Found')
    }
    logger.log(`User ${user.primaryEmail} exists.`)
    return true
  } catch (e) {
    if (e.message.includes('Resource Not Found')) {
      logger.log(`User ${sacEmail} does not exist.`)
      return false
    } else {
      logger.log(`Error checking user existence: ${e.message}`)
      throw e
    }
  }
}

function generatePassword() {
  const length = 16
  // Exclude ambiguous characters: 0,O,1,l,I and avoid punctuation for readability
  const charset = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
  let password = ''

  // Generate random password
  for (let i = 0; i < length; i++) {
    const randomIndex = Math.floor(Math.random() * charset.length)
    password += charset[randomIndex]
  }

  // Hash the password using SHA-1
  const hashedPassword = utilities.computeDigest(utilities.DigestAlgorithm.SHA_1, password)

  // Convert byte array to hex string
  const hexPassword = hashedPassword
    .map((byte) => ('0' + (byte & 0xff).toString(16)).slice(-2))
    .join('')

  return {
    password: hexPassword,
    hashFunction: 'SHA-1',
    plainPassword: password, // We'll need this for the welcome email
  }
}

function createWorkspaceUser(userData, primaryEmail, passwordData) {
  try {
    const familyName = [userData.lastName, userData.slastName].filter(Boolean).join(' ')
    const givenName = userData.initial
      ? `${userData.firstName} ${userData.initial}.`
      : userData.firstName || ''
    const address = userData.email
    const phone = userData.phone
    const recoveryEmail = userData.email
    const password = passwordData.password
    const hashFunction = passwordData.hashFunction

    const user = workspaceDirectory.Users.insert({
      primaryEmail,
      name: { familyName, givenName },
      emails: [{ address, type: 'home' }],
      phones: [{ value: normalizePhone(phone), type: 'mobile', primary: true }],
      recoveryEmail,
      password,
      hashFunction,
      changePasswordAtNextLogin: true,
    })

    return user
  } catch (error) {
    logger.log(`Error creating workspace user: ${error.message}`)
    return null
  }
}

function addEmailToGroup(email, group) {
  try {
    workspaceDirectory.Members.insert({ email: email, role: 'MEMBER' }, group)
    logger.log(`User ${email} successfully added to group ${group}.`)
    return { success: true }
  } catch (e) {
    if (e.message.includes('Member already exists')) {
      logger.log(`User ${email} is already a member of group ${group}.`)
      return { success: true }
    }
    logger.log(`Error adding user ${email} to group ${group}: ${e.message}`)
    return { success: false, error: e.message }
  }
}

function addUserToGroup(accountData) {
  // Keep both member email lists in sync at account creation, matching the
  // Admin > Sincronizar Grupos semantics: new workspace email → miembros@,
  // member's personal email → members_personal@.
  const sacResult = addEmailToGroup(accountData.email, 'miembros@sociedadastronomia.com')

  const personalEmail = accountData.userData && accountData.userData.email
  let personalResult = { success: true }
  if (personalEmail) {
    personalResult = addEmailToGroup(personalEmail, 'members_personal@sociedadastronomia.com')
  } else {
    logger.log(`No personal email for ${accountData.email}; skipped members_personal@ group add`)
  }

  if (sacResult.success && personalResult.success) {
    return { success: true }
  }
  const errors = []
  if (!sacResult.success) errors.push('miembros@: ' + sacResult.error)
  if (!personalResult.success) errors.push('members_personal@: ' + personalResult.error)
  return { success: false, error: errors.join('; ') }
}

function sendWelcomeEmail(accountData) {
  try {
    // Derive full name from firstName, lastName, slastName
    const { firstName, lastName, slastName } = accountData.userData
    const fullName = [firstName, lastName, slastName].filter(Boolean).join(' ')
    const emailBody = generateEmailBody(fullName)

    // Build membership certificate PDF with both last names
    const {
      firstName: nombre,
      initial: inicial,
      lastName: apellido1,
      slastName: apellido2,
    } = accountData.userData
    const certificatePdf = buildMembershipCertificatePdfBlob(nombre, inicial, apellido1, apellido2)
    // Build personalized welcome letter PDF
    const welcomeLetterPdf = buildWelcomeLetterPdfBlob(
      nombre,
      inicial,
      apellido1,
      apellido2,
      accountData.userData.email
    )

    // Set up email options with both attachments
    const emailOptions = { attachments: [certificatePdf, welcomeLetterPdf] }
    if (CC_EMAIL) {
      emailOptions.cc = CC_EMAIL
    }
    if (BCC_EMAIL) {
      emailOptions.bcc = BCC_EMAIL
    }

    gmailApp.sendEmail(
      accountData.userData.email,
      '¡Bienvenido/a a la Sociedad de Astronomía del Caribe!',
      emailBody,
      emailOptions
    )

    return { success: true }
  } catch (error) {
    return { success: false, error: error.message }
  }
}

function generateEmailBody(fullName) {
  return (
    `Estimado/a ${fullName},\n\n` +
    `¡Bienvenido/a a la Sociedad de Astronomía del Caribe!\n` +
    `Adjunto encontrarás tu carta de bienvenida y tu certificado de membresía.\n\n` +
    `Saludos,\n\n` +
    `Rafael Emmanuelli Jiménez\n` +
    `Presidente, Sociedad de Astronomía del Caribe`
  )
}

function validateTemplatePlaceholders(doc, placeholders) {
  const body = doc.getBody()
  const templateName = doc.getName()
  placeholders.forEach((ph) => {
    if (!body.findText(ph)) {
      throw new Error(`Template placeholder ${ph} not found in ${templateName} template`)
    }
  })
}

function buildMembershipCertificatePdfBlob(nombre, inicial, apellido1, apellido2) {
  // 1. grab the real template
  const templateFile = driveApp.getFileById(MEMBERSHIP_CERTIFICATE_TEMPLATE_ID)

  // 2. make a *new* copy of it (this returns the copy)
  const tempFile = templateFile.makeCopy(`MembershipCert-${nombre}-${Date.now()}`)

  // 3. open THAT copy
  const tempId = tempFile.getId()
  const doc = documentApp.openById(tempId)
  const body = doc.getBody()

  // Validate placeholders in membership certificate template
  validateTemplatePlaceholders(doc, ['{{Fecha}}', '{{Nombre}}', '{{Inicial}}', '{{Apellidos}}'])

  // 4. do your replacements on the copy
  const fecha = formatDateSpanish(new Date())
  body.replaceText('{{Fecha}}', fecha)
  body.replaceText('{{Nombre}}', nombre)
  body.replaceText('{{Inicial}}', inicial || '')
  const fullApellidos = [apellido1, apellido2].filter(Boolean).join(' ')
  body.replaceText('{{Apellidos}}', fullApellidos)

  doc.saveAndClose()

  // 5. export PDF and then trash the copy
  const pdfBlob = driveApp
    .getFileById(tempId)
    .getAs(MimeType.PDF)
    .setName(`Certificado-${nombre}.pdf`)

  tempFile.setTrashed(true)
  return pdfBlob
}

function buildWelcomeLetterPdfBlob(nombre, inicial, apellido1, apellido2, email) {
  // 1. grab the real template
  const templateFile = driveApp.getFileById(WELCOME_LETTER_TEMPLATE_ID)

  // 2. make a *new* copy of it (this returns the copy)
  const tempFile = templateFile.makeCopy(`WelcomeLetter-${nombre}-${Date.now()}`)

  // 3. open THAT copy
  const tempId = tempFile.getId()
  const doc = documentApp.openById(tempId)
  const body = doc.getBody()

  // Validate placeholders in welcome letter template
  validateTemplatePlaceholders(doc, [
    '{{fecha}}',
    '{{Nombre}}',
    '{{Inicial}}',
    '{{Apellidos}}',
    '{{E-mail}}',
  ])

  // 4. do your replacements on the copy
  const fecha = utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd/MM/yyyy')
  body.replaceText('{{fecha}}', fecha)
  body.replaceText('{{Nombre}}', nombre)
  body.replaceText('{{Inicial}}', inicial || '')
  const fullApellidos = [apellido1, apellido2].filter(Boolean).join(' ')
  body.replaceText('{{Apellidos}}', fullApellidos)
  body.replaceText('{{E-mail}}', email)

  doc.saveAndClose()

  // 5. export PDF and then trash the copy
  const pdfBlob = driveApp
    .getFileById(tempId)
    .getAs(MimeType.PDF)
    .setName(`CartaBienvenida-${nombre}.pdf`)

  tempFile.setTrashed(true)
  return pdfBlob
}
// #endregion

// #region Form Submission
// Admin path: an edit in RAW or a manual reprocess. Sheet editors only, so the
// row is processed at once with no email confirmation.
function handleFormSubmission(e) {
  processSubmissionNow(e.source, e.range.getSheet(), e.range.getRow())
}

function getBlockingErrors(userData) {
  return [validateEmail(userData.email), validatePhone(userData.phone)].filter(Boolean)
}

function processSubmissionNow(spreadsheet, rawSheet, row) {
  try {
    const userData = extractUserData(rawSheet, row)
    const blockingErrors = getBlockingErrors(userData)
    if (blockingErrors.length) {
      logger.log(`Validation errors (blocking): ${blockingErrors.join(', ')}`)
      userData.validationErrors = blockingErrors
      sendTemplatedEmail('USER_DATA_VALIDATION_FAILURE', userData)
      return
    }
    processRawRow(spreadsheet, rawSheet, row)
  } catch (error) {
    logger.log(`Error in processSubmissionNow: ${error.message}`)
  }
}

// Soft validation, upsert to CLEAN, and data_status. The caller has already run
// the hard validation.
function processRawRow(spreadsheet, rawSheet, row) {
  const userData = extractUserData(rawSheet, row)

  const softErrors = []
  const firstNameError = validateName(userData.firstName, 'First name')
  if (firstNameError) softErrors.push(firstNameError)

  const fullLastNameError = validateName(userData.fullLastName, 'Last name')
  if (fullLastNameError) {
    softErrors.push(fullLastNameError)
  } else {
    const lastNameError = validateName(userData.lastName, 'Last name (first part)')
    if (lastNameError) softErrors.push(lastNameError)
    if (userData.slastName) {
      const slastNameError = validateName(userData.slastName, 'Last name (second part)')
      if (slastNameError) softErrors.push(slastNameError)
    }
  }

  const initialError = validateInitial(userData.initial)
  if (initialError) softErrors.push(initialError)

  const hasSoftErrors = softErrors.length > 0
  if (hasSoftErrors) {
    logger.log(`Non-blocking validation issues: ${softErrors.join(', ')}`)
  }

  const upsertResult = upsertToCleanSheet(spreadsheet, rawSheet, row)
  if (!upsertResult.success) {
    logger.log(`Error during upsert: ${upsertResult.error}`)
    return { success: false, error: upsertResult.error }
  }

  logger.log(upsertResult.message)
  if (upsertResult.row) {
    const status = hasSoftErrors ? 'INVALID_DATA' : 'VALID'
    setCleanDataStatus(spreadsheet, upsertResult.row, status)
    if (status === 'INVALID_DATA') {
      userData.validationErrors = softErrors
      sendTemplatedEmail('USER_DATA_VALIDATION_FAILURE', userData)
    }
  }
  return { success: true, row: upsertResult.row }
}

function ensureRawConfirmColumns(rawSheet) {
  const lastCol = rawSheet.getLastColumn()
  const headers = rawSheet.getRange(1, 1, 1, lastCol).getValues()[0]
  const columns = {}
  let nextCol = lastCol
  CONFIRM_COLUMNS.forEach((name) => {
    let index = findHeaderIndex(headers, name)
    if (index === -1) {
      rawSheet.insertColumnAfter(nextCol)
      nextCol += 1
      rawSheet.getRange(1, nextCol).setValue(name)
      index = nextCol - 1
    }
    columns[name] = index + 1
  })
  return columns
}

function toMillis(value) {
  if (value === '' || value === null || value === undefined) return NaN
  return new Date(value).getTime()
}

function generateConfirmToken() {
  // Two UUIDs give 244 random bits. SHA-256 packs them into 32 bytes.
  const seed = utilities.getUuid() + utilities.getUuid()
  const bytes = utilities.computeDigest(utilities.DigestAlgorithm.SHA_256, seed)
  return utilities.base64EncodeWebSafe(bytes).replace(/=+$/, '')
}

function hashConfirmToken(token) {
  const bytes = utilities.computeDigest(utilities.DigestAlgorithm.SHA_256, String(token))
  return bytes.map((b) => ((b + 256) % 256).toString(16).padStart(2, '0')).join('')
}

function isValidConfirmToken(token) {
  return typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token)
}

function notifyConfirmLimitReached(nowMs) {
  const props = propertiesService.getScriptProperties()
  const lastAlert = Number(props.getProperty(CONFIRM_LIMIT_ALERT_PROPERTY) || 0)
  if (nowMs - lastAlert < CONFIRM_LIMIT_WINDOW_MS) return
  props.setProperty(CONFIRM_LIMIT_ALERT_PROPERTY, String(nowMs))
  sendTemplatedEmail('SUBMISSION_CONFIRMATION_LIMIT_REACHED', { limit: CONFIRM_LIMIT_GLOBAL })
}

// Send log: { "<RAW row>": [[emailKey, sentAtMs], ...] } in a script property.
// The key is a short hash, so the property holds no address.
function confirmSendLogKey(email) {
  return hashConfirmToken(email).slice(0, 16)
}

function readConfirmSendLog(nowMs) {
  const raw = propertiesService.getScriptProperties().getProperty(CONFIRM_SEND_LOG_PROPERTY)
  let parsed = {}
  try {
    parsed = raw ? JSON.parse(raw) : {}
  } catch (error) {
    logger.log(`Confirmation send log unreadable, starting a new one: ${error.message}`)
  }
  const log = {}
  Object.keys(parsed || {}).forEach((row) => {
    const entries = Array.isArray(parsed[row])
      ? parsed[row].filter(
          (entry) => Array.isArray(entry) && nowMs - Number(entry[1]) < CONFIRM_LIMIT_WINDOW_MS
        )
      : []
    if (entries.length) log[row] = entries
  })
  return log
}

// A failed write must not stop the flow: the row is already PENDING. The limit
// then falls back to confirm_sent_at for this row.
function writeConfirmSendLog(log) {
  try {
    propertiesService
      .getScriptProperties()
      .setProperty(CONFIRM_SEND_LOG_PROPERTY, JSON.stringify(log))
  } catch (error) {
    logger.log(`Confirmation send log not written: ${error.message}`)
  }
}

// The document lock, not the script lock: the payment scan holds the script
// lock for minutes, and a confirmation must not wait for it. getDocumentLock()
// returns null outside a containing document context. Then use the script lock.
function getConfirmationLock() {
  const documentLock = lockService.getDocumentLock()
  if (documentLock) return documentLock
  const scriptLock = lockService.getScriptLock()
  if (scriptLock) {
    logger.log('No document lock for the submission confirmation: using the script lock')
    return scriptLock
  }
  throw new Error('No lock available for the submission confirmation')
}

// Form trigger path: keep the row in RAW and email a confirmation link.
function startSubmissionConfirmation(spreadsheet, rawSheet, row) {
  // The lock serializes the limit check and the writes.
  const lock = getConfirmationLock()
  lock.waitLock(30000)
  try {
    return startSubmissionConfirmationLocked(spreadsheet, rawSheet, row)
  } finally {
    lock.releaseLock()
  }
}

function startSubmissionConfirmationLocked(spreadsheet, rawSheet, row) {
  const columns = ensureRawConfirmColumns(rawSheet)
  const setStatus = (targetRow, status) =>
    rawSheet.getRange(targetRow, columns.confirm_status).setValue(status)

  const userData = extractUserData(rawSheet, row)
  // The form may leave spaces around the address. Validate the trimmed address.
  userData.email = normalizeEmail(userData.email)
  const blockingErrors = getBlockingErrors(userData)
  if (blockingErrors.length) {
    logger.log(`Validation errors (blocking): ${blockingErrors.join(', ')}`)
    userData.validationErrors = blockingErrors
    sendTemplatedEmail('USER_DATA_VALIDATION_FAILURE', userData)
    setStatus(row, CONFIRM_STATUS.INVALID)
    return { status: CONFIRM_STATUS.INVALID }
  }

  const email = normalizeEmail(userData.email)
  const nowMs = Date.now()
  const data = rawSheet.getDataRange().getValues()

  // A row keeps only its last confirm_sent_at, but an edit of a form response
  // fires the submit again on the same row. The send log keeps every send of a
  // row in the window. A row with no log entry (sent before the log existed)
  // counts once from confirm_sent_at.
  const emailKey = confirmSendLogKey(email)
  const sendLog = readConfirmSendLog(nowMs)
  let sentForEmail = 0
  let sentTotal = 0
  for (let i = 1; i < data.length; i++) {
    const logged = sendLog[String(i + 1)]
    if (logged && logged.length) {
      logged.forEach((entry) => {
        sentTotal++
        if (entry[0] === emailKey) sentForEmail++
      })
      continue
    }
    const sentAt = toMillis(data[i][columns.confirm_sent_at - 1])
    if (isNaN(sentAt) || nowMs - sentAt >= CONFIRM_LIMIT_WINDOW_MS) continue
    sentTotal++
    if (normalizeEmail(data[i][RAW_EMAIL_COLUMN - 1]) === email) sentForEmail++
  }
  if (sentForEmail >= CONFIRM_LIMIT_PER_EMAIL || sentTotal >= CONFIRM_LIMIT_GLOBAL) {
    logger.log(`Confirmation email not sent for RAW row ${row}: send limit reached`)
    setStatus(row, CONFIRM_STATUS.RATE_LIMITED)
    if (sentTotal >= CONFIRM_LIMIT_GLOBAL) notifyConfirmLimitReached(nowMs)
    return { status: CONFIRM_STATUS.RATE_LIMITED }
  }

  for (let i = 1; i < data.length; i++) {
    const otherRow = i + 1
    if (otherRow === row) continue
    const sameEmail = normalizeEmail(data[i][RAW_EMAIL_COLUMN - 1]) === email
    const pending =
      String(data[i][columns.confirm_status - 1] || '').trim() === CONFIRM_STATUS.PENDING
    if (sameEmail && pending) setStatus(otherRow, CONFIRM_STATUS.SUPERSEDED)
  }

  const token = generateConfirmToken()
  rawSheet.getRange(row, columns.confirm_token_hash).setValue(hashConfirmToken(token))
  rawSheet.getRange(row, columns.confirm_sent_at).setValue(new Date(nowMs))
  setStatus(row, CONFIRM_STATUS.PENDING)
  const rowLog = sendLog[String(row)] || []
  rowLog.push([emailKey, nowMs])
  sendLog[String(row)] = rowLog
  writeConfirmSendLog(sendLog)

  const sendResult = sendTemplatedEmail('SUBMISSION_CONFIRMATION', {
    email,
    link: `${CONFIRM_LINK_BASE}#token=${token}`,
  })
  if (!sendResult.success) {
    sendTemplatedEmail('SUBMISSION_CONFIRMATION_SEND_FAILURE', { row, error: sendResult.error })
  }
  return { status: CONFIRM_STATUS.PENDING }
}

function findRowByTokenHash(rawSheet, columns, token) {
  const hash = hashConfirmToken(token)
  const data = rawSheet.getDataRange().getValues()
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][columns.confirm_token_hash - 1] || '') === hash) {
      return { row: i + 1, headers: data[0], values: data[i] }
    }
  }
  return null
}

// Maps a RAW row to an action result. Read-only.
function resolveSubmissionStatus(values, columns, nowMs) {
  const status = String(values[columns.confirm_status - 1] || '').trim()
  if (status === CONFIRM_STATUS.PENDING) {
    const sentAt = toMillis(values[columns.confirm_sent_at - 1])
    if (isNaN(sentAt) || nowMs - sentAt >= CONFIRM_LINK_LIFETIME_MS) return 'expired'
    return 'pending'
  }
  if (status === CONFIRM_STATUS.CONFIRMED) return 'already_confirmed'
  if (status === CONFIRM_STATUS.SUPERSEDED) return 'superseded'
  if (status === CONFIRM_STATUS.EXPIRED) return 'expired'
  if (status === '') return 'not_found'
  return 'error'
}

function buildSubmissionSummary(headers, values) {
  const text = (value) => (value === null || value === undefined ? '' : String(value).trim())
  const byHeader = (candidates) => {
    const index = findHeaderColumnIndex(headers, candidates)
    return index === -1 ? '' : text(values[index])
  }
  return {
    purpose: text(values[1]),
    firstName: text(values[2]),
    initial: text(values[3]),
    lastNames: text(values[4]),
    phone: text(values[6]),
    postalAddress: byHeader(['dirección postal', 'direccion postal']),
    town: byHeader(['pueblo']),
    zipcode: byHeader(['zipcode', 'zip', 'código postal', 'codigo postal', 'postal code']),
  }
}

function getSubmission(spreadsheet, token) {
  if (!isValidConfirmToken(token)) return { status: 'not_found' }
  const rawSheet = spreadsheet.getSheetByName('RAW')
  const columns = ensureRawConfirmColumns(rawSheet)
  const found = findRowByTokenHash(rawSheet, columns, token)
  if (!found) return { status: 'not_found' }
  const status = resolveSubmissionStatus(found.values, columns, Date.now())
  if (status !== 'pending') return { status }
  return { status, submission: buildSubmissionSummary(found.headers, found.values) }
}

function confirmSubmission(spreadsheet, token) {
  if (!isValidConfirmToken(token)) return { status: 'not_found' }
  const lock = getConfirmationLock()
  lock.waitLock(30000)
  try {
    const rawSheet = spreadsheet.getSheetByName('RAW')
    const columns = ensureRawConfirmColumns(rawSheet)
    const found = findRowByTokenHash(rawSheet, columns, token)
    if (!found) return { status: 'not_found' }

    const setCell = (column, value) => rawSheet.getRange(found.row, column).setValue(value)
    const status = resolveSubmissionStatus(found.values, columns, Date.now())
    const stored = String(found.values[columns.confirm_status - 1] || '').trim()
    if (status === 'expired' && stored === CONFIRM_STATUS.PENDING) {
      setCell(columns.confirm_status, CONFIRM_STATUS.EXPIRED)
    }
    if (status !== 'pending') return { status }

    setCell(columns.confirm_status, CONFIRM_STATUS.CONFIRMED)
    setCell(columns.confirmed_at, new Date())
    // The CLEAN upsert and the payment rematch can take minutes. Do them after
    // this call returns, so the member does not wait for them.
    scheduleConfirmedProcessing()
    return { status: 'confirmed' }
  } finally {
    lock.releaseLock()
  }
}

// A failed schedule must not fail the confirmation: the daily scan processes the row.
function scheduleConfirmedProcessing() {
  try {
    const waiting = scriptApp
      .getProjectTriggers()
      .some((trigger) => trigger.getHandlerFunction() === CONFIRMED_SUBMISSIONS_HANDLER)
    if (waiting) return
    scriptApp
      .newTrigger(CONFIRMED_SUBMISSIONS_HANDLER)
      .timeBased()
      .after(CONFIRMED_SUBMISSIONS_DELAY_MS)
      .create()
  } catch (error) {
    logger.log(`Confirmed submission processing not scheduled: ${error.message}`)
  }
}

// Processes each CONFIRMED row with no processed_at: CLEAN upsert, then the
// payment rematch. A crash leaves the row for the next run.
function processConfirmedSubmissions(spreadsheet) {
  const lock = getConfirmationLock()
  lock.waitLock(30000)
  try {
    const rawSheet = spreadsheet.getSheetByName('RAW')
    const columns = ensureRawConfirmColumns(rawSheet)
    const data = rawSheet.getDataRange().getValues()
    let processed = 0
    for (let i = 1; i < data.length; i++) {
      const status = String(data[i][columns.confirm_status - 1] || '').trim()
      const processedAt = data[i][columns.processed_at - 1]
      if (status !== CONFIRM_STATUS.CONFIRMED || processedAt) continue
      processConfirmedRow(spreadsheet, rawSheet, columns, i + 1)
      processed++
    }
    return { processed }
  } finally {
    lock.releaseLock()
  }
}

function processConfirmedRow(spreadsheet, rawSheet, columns, row) {
  const setCell = (column, value) => rawSheet.getRange(row, column).setValue(value)
  let result
  try {
    result = processRawRow(spreadsheet, rawSheet, row)
  } catch (error) {
    result = { success: false, error: error.message }
  }
  if (!result.success) {
    setCell(columns.confirm_status, CONFIRM_STATUS.CONFIRMED_FAILED)
    sendTemplatedEmail('SUBMISSION_PROCESSING_FAILURE', { row, error: result.error })
    return
  }
  try {
    rematchUnmatchedPayments(spreadsheet, result.row)
  } catch (error) {
    logger.log(`Payment rematch failed for RAW row ${row}: ${error.message}`)
    sendTemplatedEmail('PAYMENT_REMATCH_FAILURE', { row, error: error.message })
  }
  setCell(columns.processed_at, new Date())
}

// After a confirmation, match the payments that arrived before the member was in
// CLEAN. Same rule as the payment scan: email first, then phone.
function rematchUnmatchedPayments(spreadsheet, cleanRow) {
  if (typeof cleanRow !== 'number' || !(cleanRow > 1)) return { matched: 0 }
  const cleanSheet = spreadsheet.getSheetByName('CLEAN')
  const paymentsSheet = spreadsheet.getSheetByName('PAYMENTS')
  if (!cleanSheet || !paymentsSheet) return { matched: 0 }

  const cleanHeaders = cleanSheet.getRange(1, 1, 1, cleanSheet.getLastColumn()).getValues()[0]
  const cleanEmailIndex = findHeaderIndex(cleanHeaders, 'E-mail')
  const cleanPhoneIndex = findPhoneColumnIndex(cleanHeaders)
  const createdAtIndex = findHeaderIndex(cleanHeaders, 'created_at')

  const payments = paymentsSheet.getDataRange().getValues()
  const headers = payments[0]
  const statusIndex = findHeaderColumnIndex(headers, ['match status', 'match_status', 'status'])
  const emailIndex = findHeaderColumnIndex(headers, ['sender email', 'sender_email'])
  const phoneIndex = findHeaderColumnIndex(headers, [
    'sender phone',
    'sender_phone',
    'senderphone',
    'teléfono',
    'telefono',
    'phone',
    'tel',
  ])
  const amountIndex = findHeaderColumnIndex(headers, ['amount', 'monto', 'cantidad'])
  if (statusIndex === -1) return { matched: 0 }

  // Read CLEAN once. A read per lookup took minutes with hundreds of
  // unmatched payments.
  const cleanData = cleanSheet.getDataRange().getValues()
  let matched = 0
  for (let i = 1; i < payments.length; i++) {
    if (String(payments[i][statusIndex] || '').trim() !== 'UNMATCHED_NO_USER') continue

    const paymentEmail = emailIndex === -1 ? '' : normalizeEmail(payments[i][emailIndex])
    const paymentPhone = phoneIndex === -1 ? '' : normalizePhone(payments[i][phoneIndex])
    // Resolve the CLEAN row like the payment scan, so the cascade picks the same row.
    let resolvedRow = -1
    if (cleanEmailIndex !== -1 && paymentEmail) {
      resolvedRow = findEmailRowInData(cleanData, cleanEmailIndex, paymentEmail)
    }
    if (resolvedRow === -1 && cleanPhoneIndex !== -1 && paymentPhone) {
      resolvedRow = findPhoneRowInData(cleanData, cleanPhoneIndex, paymentPhone)
    }
    if (resolvedRow !== cleanRow) continue

    const paymentRow = i + 1
    const createdAt =
      createdAtIndex === -1 ? '' : cleanSheet.getRange(cleanRow, createdAtIndex + 1).getValue()
    const amount = amountIndex === -1 ? NaN : Number(payments[i][amountIndex])
    const isMembership = !createdAt && amount === MEMBERSHIP_FEE
    setPaymentMatchStatus(
      paymentsSheet,
      paymentRow,
      isMembership ? 'MATCHED_MEMBERSHIP_PAYMENT' : 'MATCHED_OTHER_PAYMENT'
    )
    matched++
    logger.log(`Rematch: PAYMENTS row ${paymentRow} matched CLEAN row ${cleanRow}`)
    if (isMembership) handlePaymentRecorded(paymentsSheet, cleanSheet, paymentRow)
  }
  return { matched }
}

function handleGetSubmissionAction(data, services) {
  setupServices(services || {})
  const spreadsheet = spreadsheetApp.openById(SPREADSHEET_ID)
  return jsonResponse({ success: true, ...getSubmission(spreadsheet, data && data.token) })
}

function handleConfirmSubmissionAction(data, services) {
  setupServices(services || {})
  const spreadsheet = spreadsheetApp.openById(SPREADSHEET_ID)
  return jsonResponse({ success: true, ...confirmSubmission(spreadsheet, data && data.token) })
}
function extractUserData(sheet, row) {
  const purpose = sheet.getRange(row, 2).getValue()?.toString().trim()
  const firstNameRaw = sheet.getRange(row, 3).getValue()?.toString().trim()
  const firstName = stripCommonTitles(firstNameRaw)
  const initialRaw = sheet.getRange(row, 4).getValue()?.toString().trim()
  const initial = initialRaw ? initialRaw.charAt(0).toUpperCase() : ''
  const fullLastName = sheet.getRange(row, 5).getValue()?.toString().trim()

  let lastName = ''
  let slastName = ''
  if (fullLastName) {
    const nameParts = fullLastName.split(/[\s-]/)
    lastName = nameParts[0] || ''
    slastName = nameParts[1] || ''
  }

  const email = sheet.getRange(row, 6).getValue()
  const phoneRaw = sheet.getRange(row, 7).getValue()
  const phone = normalizePhone(phoneRaw)

  return { purpose, firstName, initial, lastName, slastName, fullLastName, email, phone }
}

function validateUserData(userData) {
  // Array to collect validation errors
  const errors = []

  // Name validations
  const firstNameError = validateName(userData.firstName, 'First name')
  if (firstNameError) errors.push(firstNameError)

  // Check full last name first
  const fullLastNameError = validateName(userData.fullLastName, 'Last name')
  if (fullLastNameError) {
    errors.push(fullLastNameError)
  } else {
    // Only validate the split parts if the full last name passed validation
    const lastNameError = validateName(userData.lastName, 'Last name (first part)')
    if (lastNameError) errors.push(lastNameError)

    // Only validate second last name if it exists
    if (userData.slastName) {
      const slastNameError = validateName(userData.slastName, 'Last name (second part)')
      if (slastNameError) errors.push(slastNameError)
    }
  }

  // Initial validation
  const initialError = validateInitial(userData.initial)
  if (initialError) errors.push(initialError)

  // Email validation
  const emailError = validateEmail(userData.email)
  if (emailError) errors.push(emailError)

  // Phone validation
  const phoneError = validatePhone(userData.phone)
  if (phoneError) errors.push(phoneError)

  // Return validation result with any errors
  return {
    valid: errors.length === 0,
    errors: errors,
  }
}

function validateName(name, fieldName) {
  if (!name) {
    return `${fieldName} is missing`
  }

  if (name.length < 2) {
    return `${fieldName} is too short (minimum 2 characters)`
  }

  if (!/^[A-Za-zÀ-ÖØ-öø-ÿ\s'-]+$/.test(name)) {
    return `${fieldName} contains invalid characters`
  }

  return null
}

function validateInitial(initial) {
  if (!initial) {
    return null // Initial is optional
  }

  if (!/^[A-Za-z]$/.test(initial)) {
    return 'Initial should be a single letter'
  }

  return null
}

function validateEmail(email) {
  if (!email) {
    return 'Email is missing'
  }

  // RFC 5322 compliant email regex
  const emailRegex =
    /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/

  if (!emailRegex.test(email)) {
    return 'Email format is invalid'
  }

  if (email.length > 320) {
    // Max email length per spec
    return 'Email is too long (maximum 320 characters)'
  }

  return null
}

function validatePhone(phone) {
  // Check if phone is undefined, null, or empty string
  if (phone === undefined || phone === null || phone === '') {
    return 'Phone number is missing'
  }

  // Convert to string (handles number types from spreadsheet)
  const phoneStr = String(phone)

  // Check if it's just whitespace
  if (phoneStr.trim() === '') {
    return 'Phone number is missing'
  }

  // Remove all non-numeric characters for validation
  const numericPhone = phoneStr.replace(/\D/g, '')

  // Check for reasonable phone number length
  if (numericPhone.length < 7) {
    return `Phone number is too short (minimum 7 digits) ${numericPhone}`
  }

  if (numericPhone.length > 15) {
    // Max length per ITU-T E.164
    return `Phone number is too long (maximum 15 digits) ${numericPhone}`
  }

  // Check only for potentially harmful characters, not format
  if (/[^0-9\s()+\-.]/.test(phoneStr)) {
    return `Phone number contains invalid characters ${phoneStr}`
  }

  return null
}

function upsertToCleanSheet(spreadsheet, sourceSheet, sourceRow) {
  try {
    const cleanSheet = spreadsheet.getSheetByName('CLEAN')

    if (!cleanSheet) {
      return { success: false, error: 'CLEAN sheet not found' }
    }

    // Get column headers to ensure we're mapping correctly
    const sourceHeaders = sourceSheet.getRange(1, 1, 1, sourceSheet.getLastColumn()).getValues()[0]
    const cleanHeaders = cleanSheet.getRange(1, 1, 1, cleanSheet.getLastColumn()).getValues()[0]

    // Get the full row data from source
    const rowData = sourceSheet.getRange(sourceRow, 1, 1, sourceHeaders.length).getValues()[0]

    // Find email column indices
    const sourceEmailIndex = findHeaderIndex(sourceHeaders, 'E-mail')
    const cleanEmailIndex = findHeaderIndex(cleanHeaders, 'E-mail')

    if (sourceEmailIndex === -1 || cleanEmailIndex === -1) {
      return { success: false, error: 'Email column not found in one of the sheets' }
    }

    // Get the email from source row (normalized)
    const sourceEmail = String(rowData[sourceEmailIndex] || '')
      .trim()
      .toLowerCase()

    if (!sourceEmail) {
      return { success: false, error: 'Source email is empty' }
    }

    // Find matching row in CLEAN sheet or -1 if not found
    const matchingRow = findMatchingEmailRow(cleanSheet, cleanEmailIndex, sourceEmail)

    if (matchingRow > 1) {
      // Row found (skip header row)
      // Merge data with existing row
      mergeRowData(cleanSheet, matchingRow, cleanHeaders, rowData, sourceHeaders)
      const message = `Updated existing record in CLEAN sheet at row ${matchingRow}`
      return {
        success: true,
        message,
        action: 'updated',
        row: matchingRow,
      }
    } else {
      // No match found, insert new row mapped to CLEAN headers only
      const mappedRow = cleanHeaders.map((header) => {
        const sourceIndex = findHeaderIndex(sourceHeaders, header)
        if (sourceIndex === -1) return ''
        const headerKey = String(header || '')
          .trim()
          .toLowerCase()
        const rawValue = rowData[sourceIndex]
        if (headerKey === 'inicial' || headerKey === 'initial') {
          return normalizeInitialValue(rawValue)
        } else if (headerKey === 'e-mail' || headerKey === 'email') {
          return typeof rawValue === 'string' ? rawValue.trim().toLowerCase() : rawValue
        } else if (
          headerKey === 'phone' ||
          headerKey === 'telefono' ||
          headerKey === 'teléfono' ||
          headerKey === 'phone number' ||
          headerKey === 'tel' ||
          headerKey === 'celular' ||
          headerKey === 'whatsapp'
        ) {
          return formatPhoneForSheet(rawValue)
        } else if (
          headerKey === 'zip' ||
          headerKey === 'zipcode' ||
          headerKey === 'postal code' ||
          headerKey === 'código postal' ||
          headerKey === 'codigo postal'
        ) {
          return formatZipForSheet(rawValue)
        }
        return rawValue
      })
      cleanSheet.appendRow(mappedRow)
      const newRow = cleanSheet.getLastRow()
      return {
        success: true,
        message: `Added new record to CLEAN sheet at row ${newRow}`,
        action: 'inserted',
        row: newRow,
      }
    }
  } catch (error) {
    return { success: false, error: error.message }
  }
}

function normalizeInitialValue(value) {
  if (value === null || value === undefined) return ''
  const text = String(value).trim()
  if (!text) return ''
  return text.charAt(0).toUpperCase()
}

function stripCommonTitles(text) {
  if (!text) return ''
  let value = String(text).trim()
  const titlePattern = /^(?:dr|dra|ing|ingr|lic|sr|sra|prof|arq|msc|phd)\.?\s+/i
  // Remove repeated titles if present
  while (titlePattern.test(value)) {
    value = value.replace(titlePattern, '').trim()
  }
  return value
}

function ensureCleanStatusColumn(spreadsheet) {
  const cleanSheet = spreadsheet.getSheetByName('CLEAN')
  if (!cleanSheet) return { sheet: null, colIndex: -1 }

  const lastCol = cleanSheet.getLastColumn()
  const headers = cleanSheet.getRange(1, 1, 1, lastCol).getValues()[0]
  let colIndex = headers.indexOf('data_status')

  if (colIndex === -1) {
    // Append a new header column for data_status
    cleanSheet.insertColumnAfter(lastCol)
    const newCol = lastCol + 1
    cleanSheet.getRange(1, newCol).setValue('data_status')
    colIndex = newCol - 1 // zero-based for internal usage
  }

  // Return 0-based index for internal logic and the actual sheet
  return { sheet: cleanSheet, colIndex }
}

function setCleanDataStatus(spreadsheet, targetRow, statusValue) {
  const { sheet, colIndex } = ensureCleanStatusColumn(spreadsheet)
  if (!sheet || colIndex === -1) return

  // Convert 0-based index to 1-based column for Range API
  const colNumber = colIndex + 1
  sheet.getRange(targetRow, colNumber).setValue(statusValue)
}

function findMatchingEmailRow(sheet, emailColIndex, emailToMatch) {
  if (!emailToMatch) return -1
  return findEmailRowInData(sheet.getDataRange().getValues(), emailColIndex, emailToMatch)
}

// Same lookup as findMatchingEmailRow, on values already read.
function findEmailRowInData(data, emailColIndex, emailToMatch) {
  if (!emailToMatch) return -1

  // Skip header row, search for matching email
  for (let i = 1; i < data.length; i++) {
    const rowEmail = String(data[i][emailColIndex] || '')
      .trim()
      .toLowerCase()
    if (rowEmail === emailToMatch) {
      return i + 1 // Convert to 1-based row number
    }
  }

  return -1 // No match found
}

function findMatchingPhoneRow(sheet, phoneColIndex, phoneToMatch) {
  if (!phoneToMatch) return -1
  return findPhoneRowInData(sheet.getDataRange().getValues(), phoneColIndex, phoneToMatch)
}

// Same lookup as findMatchingPhoneRow, on values already read.
function findPhoneRowInData(data, phoneColIndex, phoneToMatch) {
  if (!phoneToMatch) return -1

  for (let i = 1; i < data.length; i++) {
    const rowPhone = normalizePhone(data[i][phoneColIndex])
    if (rowPhone && rowPhone === phoneToMatch) {
      return i + 1
    }
  }

  return -1
}

function getPhoneFromSheetRow(sheet, row) {
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0]
  const phoneColIndex = findPhoneColumnIndex(headers)
  if (phoneColIndex === -1) return null
  return sheet.getRange(row, phoneColIndex + 1).getValue()
}

function findPhoneColumnIndex(headers) {
  const normalizedHeaders = headers.map((header) =>
    String(header || '')
      .trim()
      .toLowerCase()
  )
  const candidates = ['phone', 'phone number', 'telefono', 'teléfono', 'tel', 'celular', 'whatsapp']

  for (let i = 0; i < normalizedHeaders.length; i++) {
    if (candidates.includes(normalizedHeaders[i])) {
      return i
    }
  }

  return -1
}

function normalizeEmail(email) {
  if (!email) return ''
  return String(email).trim().toLowerCase()
}

function normalizePhoneDigits(phone) {
  if (!phone) return ''
  return String(phone).replace(/\D/g, '').replace(/^0+/, '')
}

// Backward compatibility for existing calls; use digits-only for logic/matching
function normalizePhone(phone) {
  return normalizePhoneDigits(phone)
}

function formatPhoneForSheet(phoneRaw) {
  const raw = String(phoneRaw || '')
  const hasPlus = raw.trim().startsWith('+')
  const digits = normalizePhoneDigits(raw)
  const formatted = hasPlus ? `+${digits}` : digits
  // Wrap in double quotes if starts with '+' to prevent Sheets from treating as formula/number
  return hasPlus ? '"' + formatted + '"' : formatted
}

function formatZipForSheet(zipRaw) {
  const raw = String(zipRaw || '')
  const digits = raw.replace(/\D/g, '')
  if (!digits) return ''
  // Handle ZIP+4 if 9 digits present
  if (digits.length >= 9) {
    const zip5 = digits.slice(0, 5).padStart(5, '0')
    const plus4 = digits.slice(5, 9)
    return "'" + `${zip5}-${plus4}`
  }
  // Pad to 5 digits for standard ZIP
  const zip5 = digits.slice(-5).padStart(5, '0')
  return "'" + zip5
}

function normalizeHeader(header) {
  return String(header || '')
    .trim()
    .toLowerCase()
}

function findHeaderIndex(headers, headerName) {
  const normalizedTarget = normalizeHeader(headerName)
  for (let i = 0; i < headers.length; i++) {
    if (normalizeHeader(headers[i]) === normalizedTarget) {
      return i
    }
  }
  return -1
}

const SPANISH_MONTH_NAMES = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
]

function formatDateSpanish(date) {
  if (!date || isNaN(date.getTime())) return ''
  const tz =
    typeof Session !== 'undefined' && typeof Session.getScriptTimeZone === 'function'
      ? Session.getScriptTimeZone()
      : 'UTC'
  const day = utilities.formatDate(date, tz, 'd')
  const monthIndex = Number(utilities.formatDate(date, tz, 'M')) - 1
  const year = utilities.formatDate(date, tz, 'yyyy')
  const month =
    SPANISH_MONTH_NAMES[Math.max(0, Math.min(monthIndex, SPANISH_MONTH_NAMES.length - 1))]
  return `${day} de ${month} de ${year}`
}

function mergeRowData(targetSheet, targetRow, targetHeaders, sourceData, sourceHeaders) {
  // Get existing data from target row
  const existingData = targetSheet.getRange(targetRow, 1, 1, targetHeaders.length).getValues()[0]

  // Create merged data row
  const mergedData = []

  for (let i = 0; i < targetHeaders.length; i++) {
    const header = targetHeaders[i]
    const sourceIndex = findHeaderIndex(sourceHeaders, header)

    // If header exists in source and has a non-empty value, use source value
    if (sourceIndex !== -1 && sourceData[sourceIndex] !== null && sourceData[sourceIndex] !== '') {
      const headerKey = String(header || '')
        .trim()
        .toLowerCase()
      let rawValue = sourceData[sourceIndex]
      if (typeof rawValue === 'string') rawValue = rawValue.trim()
      if (headerKey === 'inicial' || headerKey === 'initial') {
        mergedData[i] = normalizeInitialValue(rawValue)
      } else if (headerKey === 'e-mail' || headerKey === 'email') {
        mergedData[i] = typeof rawValue === 'string' ? rawValue.toLowerCase() : rawValue
      } else if (
        headerKey === 'phone' ||
        headerKey === 'telefono' ||
        headerKey === 'teléfono' ||
        headerKey === 'phone number' ||
        headerKey === 'tel' ||
        headerKey === 'celular' ||
        headerKey === 'whatsapp'
      ) {
        mergedData[i] = formatPhoneForSheet(rawValue)
      } else if (
        headerKey === 'zip' ||
        headerKey === 'zipcode' ||
        headerKey === 'postal code' ||
        headerKey === 'código postal' ||
        headerKey === 'codigo postal'
      ) {
        mergedData[i] = formatZipForSheet(rawValue)
      } else {
        mergedData[i] = rawValue
      }
    } else {
      // Otherwise keep existing value
      mergedData[i] = existingData[i]
    }
  }

  // Geo column invalidation: when address fields change, wipe cached lat/lng
  // so the app re-geocodes from the updated address on next map load.
  // Safe operations (do NOT call mergeRowData):
  //   - handleNewMemberships → writes to PAYMENTS only
  //   - handleManualPaymentAction → writes to MANUAL_PAYMENTS only
  //   - handleCreateWorkspaceAccountAction → updates sac_email/created_at individually
  const GEO_TRIGGER_HEADERS = [
    'dirección postal',
    'direccion postal',
    'pueblo',
    'zipcode',
    'zip',
    'postal code',
    'código postal',
    'codigo postal',
  ]
  const GEO_COLUMNS = ['geo_lat', 'geo_lng']

  let addressChanged = false
  for (let i = 0; i < targetHeaders.length; i++) {
    const headerKey = String(targetHeaders[i] || '')
      .trim()
      .toLowerCase()
    if (GEO_TRIGGER_HEADERS.indexOf(headerKey) !== -1) {
      const existingVal = String(existingData[i] || '').trim()
      const newVal = String(mergedData[i] || '').trim()
      if (newVal !== existingVal) {
        addressChanged = true
        break
      }
    }
  }

  if (addressChanged) {
    for (let i = 0; i < targetHeaders.length; i++) {
      const headerKey = String(targetHeaders[i] || '')
        .trim()
        .toLowerCase()
      if (GEO_COLUMNS.indexOf(headerKey) !== -1) {
        mergedData[i] = ''
      }
    }
  }

  // Update the target row with merged data
  targetSheet.getRange(targetRow, 1, 1, mergedData.length).setValues([mergedData])
}

// #endregion

// #region Emails
function sendTemplatedEmail(templateId, data, options = {}) {
  try {
    const template = EMAIL_TEMPLATES[templateId]

    if (!template) {
      logger.log(`Email template "${templateId}" not found`)
      return { success: false, error: 'Template not found' }
    }

    // Evaluate template.to if it's a function; otherwise use its value.
    const templateTo = typeof template.to === 'function' ? template.to(data) : template.to
    // Resolve recipient at send-time with a fallback to the current NOTIFICATION_EMAIL
    const recipient = (options.to || templateTo || NOTIFICATION_EMAIL || '').trim()
    if (!recipient) {
      logger.log(`Template "${templateId}" not sent: no recipient configured`)
      return { success: false, error: 'no recipient' }
    }
    const subject = options.subject || template.subject
    const body = template.bodyGenerator(data)
    const emailOptions = options.emailOptions || {}

    gmailApp.sendEmail(recipient, subject, body, emailOptions)
    logger.log(`Template email "${templateId}" sent successfully to ${recipient}`)

    return { success: true }
  } catch (error) {
    logger.log(`Failed to send template email "${templateId}": ${error.message}`)
    return { success: false, error: error.message }
  }
}

const EMAIL_TEMPLATES = {
  EMAIL_CREATION_FAILURE: {
    to: NOTIFICATION_EMAIL,
    subject: 'Manual Review Required - Email Creation',
    bodyGenerator: (userData) => `
      Manual review needed for new user email creation:
      Name: ${userData.firstName} ${userData.initial || ''} ${userData.lastName} ${
        userData.slastName || ''
      }
      Personal Email: ${userData.email || 'Not provided'}
      Phone: ${userData.phone || 'Not provided'}
      
      All standard email combinations are already in use.
      Please review and create a custom email for this user.
    `,
  },
  USER_DATA_VALIDATION_FAILURE: {
    to: NOTIFICATION_EMAIL,
    subject: 'User Data Validation Failed',
    bodyGenerator: (userData) => {
      let errorDetails = ''
      if (userData.validationErrors && userData.validationErrors.length > 0) {
        errorDetails = 'Validation errors: "' + userData.validationErrors.join('", "') + '"'
      }

      return `
        User data validation failed for spreadsheet entry:
        
        ${errorDetails}
        
        Provided data:
        Name: ${userData.firstName || '[MISSING]'} ${userData.initial || ''} ${
          userData.lastName || '[MISSING]'
        } ${userData.slastName || ''}
        Personal Email: ${userData.email || '[MISSING]'}
        Phone: ${userData.phone || '[MISSING]'}
        
        Please review the spreadsheet entry and ensure all data meets validation requirements.
      `
    },
  },
  PAYMENT_INVALID: {
    to: NOTIFICATION_EMAIL,
    subject: 'Invalid membership payment detected',
    bodyGenerator: (data) => `
      An invalid membership payment was detected in the PAYMENTS sheet.
      Row: ${data.row}
      Sender Email: ${data.senderEmail || '[missing]'}
      Amount Sent: ${data.sentAmount}
      Required Fee: ${data.membershipFee}

      Please review this entry for potential issues.
    `,
  },
  PAYMENT_NO_USER: {
    to: NOTIFICATION_EMAIL,
    subject: 'Payment received from unregistered user',
    bodyGenerator: (paymentData) => `
      A payment was received from an email address not found in the CLEAN sheet.
      
      Payment Details:
      Sender Email: ${paymentData.sender_email}
      Sender Name: ${paymentData.sender_name}
      Sender Phone: ${paymentData.sender_phone}
      Amount: $${paymentData.amount}
      Date: ${paymentData.payment_date} ${paymentData.payment_time}
      Message: ${paymentData.payment_message || 'N/A'}
      
      Email Details:
      Subject: ${paymentData.email_subject}
      From: ${paymentData.email_from}
      To: ${paymentData.email_to}
      Message ID: ${paymentData.message_id}
      
      Action Required: Please add this user to the system manually or investigate the payment.
    `,
  },
  RENEWAL_PAYMENT_INVALID: {
    to: NOTIFICATION_EMAIL,
    subject: 'Invalid renewal payment amount',
    bodyGenerator: (data) => `
      An invalid renewal payment amount was received.

      Member Email: ${data.email}
      Amount Sent: $${data.sentAmount}
      Required Fee: $${data.membershipFee}

      Please review this payment and contact the member if necessary.
    `,
  },
  PHOTO_UPLOADED: {
    to: NOTIFICATION_EMAIL,
    subject: 'Member profile photo uploaded',
    bodyGenerator: (data) => {
      const action = data.isFirstUpload
        ? 'uploaded their profile picture for the first time'
        : 'updated their profile picture'
      return (
        `Member ${data.memberName || '[unknown]'} has ${action}.\n\n` +
        `This is an automated heads-up. No action is required automatically; you may ` +
        `optionally print and mail a physical ID card to the member.\n\n` +
        `-- SAC`
      )
    },
  },
  PROFILE_SETUP_NUDGE: {
    to: (data) => data.personalEmail,
    subject: 'Completa tu perfil de miembro SAC',
    bodyGenerator: (data) =>
      `Hola ${data.firstName},\n\n` +
      `Tu membresia en la Sociedad de Astronomia del Caribe ha sido activada.\n\n` +
      `Para completar tu perfil y obtener tu tarjeta de identificacion digital, ` +
      `sube tu foto de perfil visitando:\n` +
      `https://sociedadastronomia.com/member/profile\n\n` +
      `Pasos:\n` +
      `1) Accede con tu cuenta SAC (correo @sociedadastronomia.com)\n` +
      `2) Sube tu foto de perfil\n` +
      `3) Tu ID digital estará disponible en tu perfil\n\n` +
      `Gracias,\n` +
      `-- SAC`,
  },
  // Sent to the address in the form. It must contain no value from the form:
  // the person who submits the form controls those values.
  SUBMISSION_CONFIRMATION: {
    to: (data) => data.email,
    subject: 'Confirma tu formulario de membresía SAC',
    bodyGenerator: (data) =>
      `Hola,\n\n` +
      `Recibimos un formulario de membresía de la Sociedad de Astronomía del Caribe con este correo electrónico.\n\n` +
      `Para confirmar que lo enviaste tú, abre este enlace, revisa los datos y oprime "Confirmar":\n` +
      `${data.link}\n\n` +
      `El enlace vence en 7 días.\n\n` +
      `Si no enviaste este formulario, ignora este mensaje. No se hará ningún cambio.\n\n` +
      `-- SAC`,
  },
  SUBMISSION_CONFIRMATION_SEND_FAILURE: {
    to: NOTIFICATION_EMAIL,
    subject: 'Form confirmation email not sent',
    bodyGenerator: (data) =>
      `The confirmation email for RAW row ${data.row} was not sent.\n` +
      `Error: ${data.error}\n\n` +
      `The row stays PENDING. To process it without a confirmation, edit the row in RAW.`,
  },
  SUBMISSION_CONFIRMATION_FLOW_FAILURE: {
    to: NOTIFICATION_EMAIL,
    subject: 'Form submission confirmation flow failed',
    bodyGenerator: (data) =>
      `The confirmation flow for RAW row ${data.row} stopped with an error.\n` +
      `Error: ${data.error}\n\n` +
      `The row has no confirmation status and the member got no confirmation email.\n` +
      `To process the row, run a manual reprocess of it, or ask the member to submit the form again.`,
  },
  SUBMISSION_CONFIRMATION_LIMIT_REACHED: {
    to: NOTIFICATION_EMAIL,
    subject: 'Form confirmation limit reached',
    bodyGenerator: (data) =>
      `The script sent ${data.limit} confirmation emails in the last 24 hours.\n` +
      `New form submissions get the status RATE_LIMITED and no email.\n\n` +
      `Check RAW for a flood of fake submissions. To process a real one, edit its row in RAW.`,
  },
  SUBMISSION_PROCESSING_FAILURE: {
    to: NOTIFICATION_EMAIL,
    subject: 'Confirmed form submission not processed',
    bodyGenerator: (data) =>
      `A member confirmed RAW row ${data.row}, but the processing failed.\n` +
      `Error: ${data.error}\n\n` +
      `The row status is CONFIRMED_FAILED. Fix the cause, then edit the row in RAW to process it.`,
  },
  CONFIRMED_SUBMISSIONS_RUN_FAILURE: {
    to: NOTIFICATION_EMAIL,
    subject: 'Confirmed form submissions not processed',
    bodyGenerator: (data) =>
      `The background run for confirmed form submissions failed.\n` +
      `Error: ${data.error}\n\n` +
      `The confirmed rows keep the status CONFIRMED with no processed_at. ` +
      `The daily payment scan tries them again.`,
  },
  PAYMENT_REMATCH_FAILURE: {
    to: NOTIFICATION_EMAIL,
    subject: 'Payment rematch failed after a form confirmation',
    bodyGenerator: (data) =>
      `RAW row ${data.row} was confirmed and written to CLEAN, but the payment rematch failed.\n` +
      `Error: ${data.error}\n\n` +
      `Check PAYMENTS for UNMATCHED_NO_USER rows of this member and use Manual Payment.`,
  },
}
// #endregion
