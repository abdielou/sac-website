// test/gmail-log.test.js
// Reports API reader: auth setup, pagination, filters, normalization, caching

const mockRequest = jest.fn()

jest.mock('google-auth-library', () => ({
  JWT: jest.fn().mockImplementation((opts) => ({ opts, request: mockRequest })),
}))

jest.mock('../lib/gmail-senders', () => ({
  fetchSenders: jest.fn(),
  createGmailAuth: jest.fn(() => ({ kind: 'gmail-auth' })),
}))

import { JWT } from 'google-auth-library'
import { fetchSenders, createGmailAuth } from '../lib/gmail-senders'
import { invalidateCache, CACHE_KEYS } from '../lib/cache'
import {
  fetchGmailLogRecords,
  getEmailAccountability,
  splitWindows,
  isRateLimitError,
  GmailLogConfigError,
} from '../lib/gmail-log'

const ENV = { ...process.env }

const activity = (over) => ({
  id: { time: '2026-09-01T10:00:00.000Z' },
  actor: { email: 'Info@example.org' },
  events: [
    {
      name: 'delivery',
      parameters: [
        {
          name: 'event_info',
          messageValue: { parameter: [{ name: 'mail_event_type', intValue: '2' }] },
        },
        {
          name: 'message_info',
          messageValue: {
            parameter: [
              { name: 'rfc2822_message_id', value: '<m1@ext.com>' },
              { name: 'subject', value: 'Hola' },
              { name: 'flattened_destinations', value: 'mailing-list-server::info@example.org' },
            ],
          },
        },
      ],
    },
  ],
  ...over,
})

beforeEach(() => {
  jest.clearAllMocks()
  invalidateCache(CACHE_KEYS.INQUIRIES)
  process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = 'sa@example.iam'
  process.env.GOOGLE_PRIVATE_KEY = 'line1\\nline2'
  process.env.GOOGLE_REPORTS_ADMIN_EMAIL = 'admin@example.org'
  process.env.EMAIL_GROUP_ADDRESS = 'info@example.org'
  delete process.env.GMAIL_SENDER_LABEL
  delete process.env.GMAIL_SENDER_MAILBOX
  fetchSenders.mockResolvedValue(new Map())
})

afterAll(() => {
  process.env = ENV
})

describe('splitWindows', () => {
  test('returns one window for a range inside the limit', () => {
    expect(splitWindows('2026-08-08T00:00:00.000Z', '2026-09-07T00:00:00.000Z')).toEqual([
      { startTime: '2026-08-08T00:00:00.000Z', endTime: '2026-09-07T00:00:00.000Z' },
    ])
  })

  test('splits a long range into contiguous 30-day windows ending at endTime', () => {
    const windows = splitWindows('2026-03-11T00:00:00.000Z', '2026-09-07T12:00:00.000Z')
    expect(windows).toHaveLength(7)
    expect(windows[0].startTime).toBe('2026-03-11T00:00:00.000Z')
    expect(windows[6].endTime).toBe('2026-09-07T12:00:00.000Z')
    for (let i = 1; i < windows.length; i++) {
      expect(windows[i].startTime).toBe(windows[i - 1].endTime)
      const days = (new Date(windows[i].endTime) - new Date(windows[i].startTime)) / 86400000
      expect(days).toBeLessThanOrEqual(30)
    }
  })

  test('returns no windows for an empty range', () => {
    expect(splitWindows('2026-09-07T00:00:00.000Z', '2026-09-07T00:00:00.000Z')).toEqual([])
  })
})

describe('fetchGmailLogRecords', () => {
  test('builds the URL with user key, filter, window, and page size, then normalizes records', async () => {
    mockRequest.mockResolvedValueOnce({ data: { items: [activity()] } })
    const auth = { request: mockRequest }
    const records = await fetchGmailLogRecords({
      auth,
      userKey: 'info@example.org',
      mailEventType: 2,
      startTime: '2026-08-08T00:00:00.000Z',
      endTime: '2026-09-07T00:00:00.000Z',
    })
    const url = new URL(mockRequest.mock.calls[0][0].url)
    expect(url.pathname).toBe(
      '/admin/reports/v1/activity/users/info%40example.org/applications/gmail'
    )
    expect(url.searchParams.get('filters')).toBe('event_info.mail_event_type==2')
    expect(url.searchParams.get('startTime')).toBe('2026-08-08T00:00:00.000Z')
    expect(url.searchParams.get('endTime')).toBe('2026-09-07T00:00:00.000Z')
    expect(url.searchParams.get('maxResults')).toBe('1000')
    expect(records).toEqual([
      {
        time: '2026-09-01T10:00:00.000Z',
        actor: 'info@example.org',
        messageId: '<m1@ext.com>',
        subject: 'Hola',
        destinations: 'mailing-list-server::info@example.org',
        spam: false,
      },
    ])
  })

  test('follows nextPageToken until the last page', async () => {
    mockRequest
      .mockResolvedValueOnce({ data: { items: [activity()], nextPageToken: 'p2' } })
      .mockResolvedValueOnce({
        data: { items: [activity({ id: { time: '2026-09-02T10:00:00.000Z' } })] },
      })
    const records = await fetchGmailLogRecords({
      auth: { request: mockRequest },
      userKey: 'all',
      mailEventType: 9,
      startTime: '2026-08-08T00:00:00.000Z',
      endTime: '2026-09-07T00:00:00.000Z',
    })
    expect(records).toHaveLength(2)
    const second = new URL(mockRequest.mock.calls[1][0].url)
    expect(second.searchParams.get('pageToken')).toBe('p2')
  })

  test('returns an empty list when the API has no items', async () => {
    mockRequest.mockResolvedValueOnce({ data: {} })
    const records = await fetchGmailLogRecords({
      auth: { request: mockRequest },
      userKey: 'all',
      mailEventType: 1,
      startTime: '2026-08-08T00:00:00.000Z',
      endTime: '2026-09-07T00:00:00.000Z',
    })
    expect(records).toEqual([])
  })
})

describe('getEmailAccountability', () => {
  test('throws GmailLogConfigError when an env var is missing', async () => {
    delete process.env.GOOGLE_REPORTS_ADMIN_EMAIL
    await expect(getEmailAccountability()).rejects.toBeInstanceOf(GmailLogConfigError)
    expect(mockRequest).not.toHaveBeenCalled()
  })

  test('creates a JWT that impersonates the admin with the audit scope', async () => {
    mockRequest.mockResolvedValue({ data: { items: [] } })
    await getEmailAccountability(true)
    expect(JWT).toHaveBeenCalledWith({
      email: 'sa@example.iam',
      key: 'line1\nline2',
      scopes: ['https://www.googleapis.com/auth/admin.reports.audit.readonly'],
      subject: 'admin@example.org',
    })
  })

  test('runs the three queries and returns threads', async () => {
    // The same record answers all three queries: it is the inbound message,
    // a reply event by the group (ignored), and the group's fan-out event.
    mockRequest.mockResolvedValue({ data: { items: [activity()] } })
    const { data, fromCache } = await getEmailAccountability(true)
    expect(fromCache).toBe(false)
    // 180 days = 6 windows of 30 days, per query
    expect(mockRequest).toHaveBeenCalledTimes(18)
    // The three queries run concurrently, so only the counts are stable
    const filters = mockRequest.mock.calls.map((c) => new URL(c[0].url).searchParams.get('filters'))
    const perType = {}
    for (const f of filters) perType[f] = (perType[f] ?? 0) + 1
    expect(perType).toEqual({
      'event_info.mail_event_type==2': 6,
      'event_info.mail_event_type==9': 6,
      'event_info.mail_event_type==1': 6,
    })
    const spans = mockRequest.mock.calls.slice(0, 6).map((c) => {
      const u = new URL(c[0].url)
      return (
        (new Date(u.searchParams.get('endTime')) - new Date(u.searchParams.get('startTime'))) /
        86400000
      )
    })
    expect(spans).toEqual([30, 30, 30, 30, 30, 30])
    // Received events are read for all users: the group's own records give
    // the inbound list and the member copies give the spam verdicts.
    const inboundUrl = new URL(mockRequest.mock.calls[0][0].url)
    expect(inboundUrl.pathname).toContain('/users/all/')
    expect(data.threads).toHaveLength(1)
    expect(data.threads[0].subject).toBe('Hola')
    expect(data.windowDays).toBe(180)
  })

  test('serves the second call from cache', async () => {
    mockRequest.mockResolvedValue({ data: { items: [] } })
    await getEmailAccountability(true)
    const second = await getEmailAccountability()
    expect(second.fromCache).toBe(true)
    expect(mockRequest).toHaveBeenCalledTimes(18)
  })

  test('propagates API errors', async () => {
    mockRequest.mockRejectedValue(new Error('Admin SDK API has not been used'))
    await expect(getEmailAccountability(true)).rejects.toThrow('Admin SDK API has not been used')
  })
})

describe('getEmailAccountability senders', () => {
  test('skips the sender lookup when GMAIL_SENDER_LABEL is empty', async () => {
    mockRequest.mockResolvedValue({ data: { items: [] } })
    const { data } = await getEmailAccountability(true)
    expect(fetchSenders).not.toHaveBeenCalled()
    expect(data.senderStatus).toEqual({ ok: false, reason: 'not_configured' })
  })

  test('reads senders from the admin mailbox by default and reports the count', async () => {
    process.env.GMAIL_SENDER_LABEL = 'SAC/info'
    // The same record answers all three queries: it is the inbound message,
    // a reply event by the group (ignored), and the group's fan-out event.
    mockRequest.mockResolvedValue({ data: { items: [activity()] } })
    fetchSenders.mockResolvedValue(
      new Map([['<m1@ext.com>', { name: 'Ana', email: 'ana@ext.com', date: 'x' }]])
    )
    const { data } = await getEmailAccountability(true)
    expect(createGmailAuth).toHaveBeenCalledWith('admin@example.org')
    expect(fetchSenders).toHaveBeenCalledWith(
      expect.objectContaining({
        auth: { kind: 'gmail-auth' },
        mailbox: 'admin@example.org',
        labelName: 'SAC/info',
      })
    )
    expect(data.senderStatus).toEqual({ ok: true, count: 1 })
    expect(data.threads[0].sender).toEqual({ name: 'Ana', email: 'ana@ext.com' })
  })

  test('uses GMAIL_SENDER_MAILBOX when set', async () => {
    process.env.GMAIL_SENDER_LABEL = 'SAC/info'
    process.env.GMAIL_SENDER_MAILBOX = 'bot@example.org'
    mockRequest.mockResolvedValue({ data: { items: [] } })
    await getEmailAccountability(true)
    expect(createGmailAuth).toHaveBeenCalledWith('bot@example.org')
  })

  test('lists only messages the mailbox holds when the label was read', async () => {
    process.env.GMAIL_SENDER_LABEL = 'SAC/info'
    mockRequest.mockResolvedValue({ data: { items: [activity()] } })
    fetchSenders.mockResolvedValue(new Map())
    const { data } = await getEmailAccountability(true)
    expect(data.threads).toHaveLength(0)
    expect(data.noCopyCount).toBe(1)
  })

  test('keeps the threads when the sender lookup fails', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
    process.env.GMAIL_SENDER_LABEL = 'SAC/info'
    // The same record answers all three queries: it is the inbound message,
    // a reply event by the group (ignored), and the group's fan-out event.
    mockRequest.mockResolvedValue({ data: { items: [activity()] } })
    fetchSenders.mockRejectedValue(new Error('unauthorized_client'))
    const { data } = await getEmailAccountability(true)
    expect(data.threads).toHaveLength(1)
    expect(data.threads[0].sender).toBeNull()
    // The error text stays in the server log. The page gets a code.
    expect(data.senderStatus).toEqual({ ok: false, reason: 'gmail_error' })
    spy.mockRestore()
  })
})

describe('isRateLimitError', () => {
  const err = (status, reason) => ({
    response: { status, data: { error: { errors: reason ? [{ reason }] : [] } } },
  })

  test('treats 429 and a 403 quota reason as retryable', () => {
    expect(isRateLimitError(err(429))).toBe(true)
    expect(isRateLimitError(err(403, 'rateLimitExceeded'))).toBe(true)
    expect(isRateLimitError(err(403, 'quotaExceeded'))).toBe(true)
  })

  test('leaves other failures alone', () => {
    expect(isRateLimitError(err(403, 'forbidden'))).toBe(false)
    expect(isRateLimitError(err(500))).toBe(false)
    expect(isRateLimitError(undefined)).toBe(false)
  })
})

describe('report query throttling', () => {
  const window = {
    userKey: 'all',
    mailEventType: 2,
    startTime: '2026-08-08T00:00:00.000Z',
    endTime: '2026-09-07T00:00:00.000Z',
  }

  test('retries a rate-limited query and returns its records', async () => {
    let firstCall = true
    mockRequest.mockImplementation(async () => {
      if (firstCall) {
        firstCall = false
        throw {
          response: { status: 429, data: { error: { errors: [{ reason: 'rateLimitExceeded' }] } } },
        }
      }
      return { data: { items: [] } }
    })
    const records = await fetchGmailLogRecords({ auth: { request: mockRequest }, ...window })
    expect(records).toEqual([])
    // one window, so the retry is the only extra call
    expect(mockRequest).toHaveBeenCalledTimes(2)
  })

  test('does not retry a failure that is not a quota error', async () => {
    mockRequest.mockRejectedValue({
      response: { status: 403, data: { error: { errors: [{ reason: 'forbidden' }] } } },
    })
    await expect(
      fetchGmailLogRecords({ auth: { request: mockRequest }, ...window })
    ).rejects.toBeDefined()
    expect(mockRequest).toHaveBeenCalledTimes(1)
  })

  test('never runs more than six queries at once across concurrent callers', async () => {
    let active = 0
    let peak = 0
    mockRequest.mockImplementation(async () => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise((r) => setTimeout(r, 5))
      active -= 1
      return { data: { items: [] } }
    })
    // Two six-month ranges = 12 windows wanting to run at the same time
    const range = {
      userKey: 'all',
      startTime: '2026-03-11T00:00:00.000Z',
      endTime: '2026-09-07T00:00:00.000Z',
    }
    await Promise.all([
      fetchGmailLogRecords({ auth: { request: mockRequest }, mailEventType: 2, ...range }),
      fetchGmailLogRecords({ auth: { request: mockRequest }, mailEventType: 1, ...range }),
    ])
    expect(mockRequest).toHaveBeenCalledTimes(12)
    expect(peak).toBeLessThanOrEqual(6)
    expect(peak).toBeGreaterThan(1)
  })
})
