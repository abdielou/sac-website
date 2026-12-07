// test/apps-script/harness.js
// Loads appsscript/CreateUser.js into a Node vm context with fake Google
// services, so Jest can test the Apps Script logic. The script is plain
// global code; every top-level function becomes a property of the context.

const fs = require('fs')
const path = require('path')
const vm = require('vm')
const nodeCrypto = require('crypto')

const SOURCE = fs.readFileSync(path.join(__dirname, '../../appsscript/CreateUser.js'), 'utf8')

const RAW_HEADERS = [
  'Timestamp',
  'Propósito del formulario',
  'Nombre',
  'Inicial',
  'Apellidos',
  'E-mail',
  'Teléfono',
  'Dirección postal',
  'Pueblo',
  'Zipcode',
]
const CLEAN_HEADERS = [...RAW_HEADERS, 'data_status', 'created_at', 'sac_email']
const PAYMENTS_HEADERS = [
  'timestamp',
  'amount',
  'sender_name',
  'sender_phone',
  'sender_email',
  'message_id',
  'match_status',
]

function rawRow(overrides = {}) {
  const v = {
    timestamp: new Date('2026-12-01T12:00:00Z'),
    purpose: 'Nuevo miembro',
    firstName: 'Ana',
    initial: 'M',
    lastNames: 'Rivera Soto',
    email: 'ana@example.com',
    phone: '787-555-0101',
    address: 'PO Box 1',
    town: 'Ponce',
    zip: '00716',
    ...overrides,
  }
  return [
    v.timestamp,
    v.purpose,
    v.firstName,
    v.initial,
    v.lastNames,
    v.email,
    v.phone,
    v.address,
    v.town,
    v.zip,
  ]
}

class FakeSheet {
  constructor(name, rows) {
    this.name = name
    this.rows = rows.map((r) => r.slice())
  }
  getName() {
    return this.name
  }
  getLastRow() {
    return this.rows.length
  }
  getLastColumn() {
    return this.rows.reduce((max, r) => Math.max(max, r.length), 0)
  }
  cell(row, col) {
    const r = this.rows[row - 1]
    return r && r[col - 1] !== undefined ? r[col - 1] : ''
  }
  setCell(row, col, value) {
    while (this.rows.length < row) this.rows.push([])
    const r = this.rows[row - 1]
    while (r.length < col - 1) r.push('')
    r[col - 1] = value
  }
  getRange(row, col, numRows = 1, numCols = 1) {
    const sheet = this
    const range = {
      getRow: () => row,
      getColumn: () => col,
      getNumColumns: () => numCols,
      getSheet: () => sheet,
      getValue: () => sheet.cell(row, col),
      setValue: (value) => {
        sheet.setCell(row, col, value)
        return range
      },
      getValues: () =>
        Array.from({ length: numRows }, (_, i) =>
          Array.from({ length: numCols }, (_, j) => sheet.cell(row + i, col + j))
        ),
      setValues: (values) => {
        values.forEach((r, i) => r.forEach((v, j) => sheet.setCell(row + i, col + j, v)))
        return range
      },
    }
    return range
  }
  getDataRange() {
    const width = this.getLastColumn()
    return {
      getValues: () =>
        this.rows.map((r) =>
          Array.from({ length: width }, (_, j) => (r[j] !== undefined ? r[j] : ''))
        ),
    }
  }
  appendRow(values) {
    this.rows.push(values.slice())
  }
  // Columns are sparse in the fake; a new header is written with setValue.
  insertColumnAfter() {}
}

class FakeSpreadsheet {
  constructor(sheets) {
    this.sheets = sheets
  }
  getSheetByName(name) {
    return this.sheets.find((s) => s.getName() === name) || null
  }
  // extractUserData used getActiveSheet() before Task 2. RAW is the active sheet.
  getActiveSheet() {
    return this.getSheetByName('RAW')
  }
}

function makeWorkbook({ raw = [], clean = [], payments = [] } = {}) {
  const rawSheet = new FakeSheet('RAW', [RAW_HEADERS, ...raw])
  const cleanSheet = new FakeSheet('CLEAN', [CLEAN_HEADERS, ...clean])
  const paymentsSheet = new FakeSheet('PAYMENTS', [PAYMENTS_HEADERS, ...payments])
  return {
    spreadsheet: new FakeSpreadsheet([rawSheet, cleanSheet, paymentsSheet]),
    raw: rawSheet,
    clean: cleanSheet,
    payments: paymentsSheet,
  }
}

function loadCreateUser({ properties = {} } = {}) {
  const sent = []
  const logs = []
  const props = { WEB_APP_SECRET: 'test-secret', ...properties }
  const propertiesService = {
    getScriptProperties: () => ({
      getProperty: (key) => (key in props ? props[key] : null),
      setProperty: (key, value) => {
        props[key] = String(value)
      },
    }),
  }
  const lock = {
    waitLock: jest.fn(),
    tryLock: jest.fn(() => true),
    releaseLock: jest.fn(),
  }
  const lockService = { getDocumentLock: jest.fn(() => lock), getScriptLock: jest.fn(() => lock) }
  const utilities = {
    DigestAlgorithm: { SHA_256: 'sha256' },
    getUuid: () => nodeCrypto.randomUUID(),
    // Apps Script returns signed bytes (-128..127).
    computeDigest: (algorithm, value) =>
      Array.from(nodeCrypto.createHash(algorithm).update(String(value), 'utf8').digest()).map(
        (b) => (b > 127 ? b - 256 : b)
      ),
    // Apps Script pads with '='.
    base64EncodeWebSafe: (bytes) =>
      Buffer.from(bytes.map((b) => b & 255))
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_'),
  }
  const gmailApp = {
    sendEmail: jest.fn((to, subject, body, options) => {
      sent.push({ to, subject, body, options })
    }),
  }
  const Logger = { log: (m) => logs.push(String(m)), getLog: () => logs.join('\n') }
  // Project triggers. A trigger is { handler, afterMs }.
  const triggers = []
  const scriptApp = {
    newTrigger: jest.fn((handler) => {
      const trigger = { handler, afterMs: null, getHandlerFunction: () => handler }
      const builder = {
        timeBased: () => builder,
        after: (ms) => {
          trigger.afterMs = ms
          return builder
        },
        create: () => {
          triggers.push(trigger)
          return trigger
        },
      }
      return builder
    }),
    getProjectTriggers: jest.fn(() => triggers.slice()),
    deleteTrigger: jest.fn((trigger) => {
      const index = triggers.indexOf(trigger)
      if (index !== -1) triggers.splice(index, 1)
    }),
  }

  const ctx = {
    console,
    PropertiesService: propertiesService,
    Logger,
    ContentService: {
      MimeType: { JSON: 'json' },
      createTextOutput: (content) => ({
        content,
        setMimeType() {
          return this
        },
      }),
    },
  }
  vm.createContext(ctx)
  vm.runInContext(SOURCE, ctx, { filename: 'CreateUser.js' })

  const services = {
    logger: Logger,
    gmailApp,
    utilities,
    lockService,
    propertiesService,
    scriptApp,
    spreadsheetApp: { openById: jest.fn() },
    workspaceDirectory: {},
    driveApp: {},
    documentApp: {},
    NOTIFICATION_EMAIL: 'admin@example.com',
    CC_EMAIL: '',
    BCC_EMAIL: '',
    MEMBERSHIP_CERTIFICATE_TEMPLATE_ID: '',
    WELCOME_LETTER_TEMPLATE_ID: '',
    SPREADSHEET_ID: 'sheet-id',
  }
  ctx.setupServices(services)
  return { ctx, services, sent, logs, lock, lockService, props, scriptApp, triggers }
}

module.exports = {
  loadCreateUser,
  FakeSheet,
  FakeSpreadsheet,
  makeWorkbook,
  rawRow,
  RAW_HEADERS,
  CLEAN_HEADERS,
  PAYMENTS_HEADERS,
}
