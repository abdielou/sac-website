// Public endpoints for the confirmation of membership form submissions.

jest.mock('next/server', () => ({
  NextResponse: {
    json: (body, init) => ({
      status: init?.status ?? 200,
      headers: init?.headers || {},
      json: async () => body,
    }),
  },
}))
jest.mock('../lib/apps-script', () => ({
  getSubmission: jest.fn(),
  confirmSubmission: jest.fn(),
}))
jest.mock('../lib/cache', () => ({ invalidateCache: jest.fn() }))

import { getSubmission, confirmSubmission } from '../lib/apps-script'
import { invalidateCache } from '../lib/cache'
import { POST as postSubmission } from '../app/api/membership/submission/route'
import { POST as postConfirm } from '../app/api/membership/confirm/route'
import { isValidSubmissionToken, readSubmissionToken } from '../lib/submission-token'

const TOKEN = 'a'.repeat(21) + '-_' + 'Z'.repeat(20)
const request = (body) => ({ json: async () => body })
const badJsonRequest = { json: async () => JSON.parse('{') }

beforeEach(() => {
  jest.clearAllMocks()
  jest.spyOn(console, 'error').mockImplementation(() => {})
})

describe('isValidSubmissionToken', () => {
  it('accepts 43 base64url characters only', () => {
    expect(isValidSubmissionToken(TOKEN)).toBe(true)
    expect(isValidSubmissionToken(TOKEN.slice(1))).toBe(false)
    expect(isValidSubmissionToken(TOKEN + 'a')).toBe(false)
    expect(isValidSubmissionToken('a'.repeat(42) + '=')).toBe(false)
    expect(isValidSubmissionToken(null)).toBe(false)
  })
})

describe('readSubmissionToken', () => {
  it('returns the token from a valid body', async () => {
    expect(await readSubmissionToken(request({ token: TOKEN }))).toBe(TOKEN)
  })
  it('returns null for malformed JSON, a missing body, a missing token, or a wrong type', async () => {
    expect(await readSubmissionToken(badJsonRequest)).toBeNull()
    expect(await readSubmissionToken(request(null))).toBeNull()
    expect(await readSubmissionToken(request({}))).toBeNull()
    expect(await readSubmissionToken(request({ token: 123 }))).toBeNull()
    expect(await readSubmissionToken(request({ token: 'short' }))).toBeNull()
  })
})

describe.each([
  ['submission', postSubmission, getSubmission],
  ['confirm', postConfirm, confirmSubmission],
])('POST /api/membership/%s', (_name, POST, helper) => {
  it('returns 400 for a bad token and does not call Apps Script', async () => {
    for (const req of [request({ token: 'short' }), request({}), badJsonRequest]) {
      const res = await POST(req)
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ status: 'invalid' })
    }
    expect(helper).not.toHaveBeenCalled()
  })

  it('returns 502 when Apps Script throws', async () => {
    helper.mockRejectedValue(new Error('timeout'))
    const res = await POST(request({ token: TOKEN }))
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ status: 'unavailable' })
  })

  it('returns 502 when Apps Script reports a failure or an unknown status', async () => {
    helper.mockResolvedValueOnce({ success: false, error: 'Unauthorized' })
    expect((await POST(request({ token: TOKEN }))).status).toBe(502)
    helper.mockResolvedValueOnce({ success: true, status: 'weird' })
    expect((await POST(request({ token: TOKEN }))).status).toBe(502)
  })

  it('sends no-store and no-referrer headers', async () => {
    helper.mockResolvedValue({ success: true, status: 'expired' })
    const res = await POST(request({ token: TOKEN }))
    expect(res.headers).toEqual({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
    expect((await POST(request({ token: 'x' }))).headers).toEqual(res.headers)
  })
})

describe('POST /api/membership/submission', () => {
  it('returns the submission for a pending row', async () => {
    const submission = { firstName: 'Ana', town: 'Ponce' }
    getSubmission.mockResolvedValue({ success: true, status: 'pending', submission })
    const res = await postSubmission(request({ token: TOKEN }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: 'pending', submission })
    expect(getSubmission).toHaveBeenCalledWith(TOKEN)
  })

  it('returns no submission data for another status', async () => {
    getSubmission.mockResolvedValue({ success: true, status: 'superseded', submission: { x: 1 } })
    expect(await (await postSubmission(request({ token: TOKEN }))).json()).toEqual({
      status: 'superseded',
    })
  })
})

describe('POST /api/membership/confirm', () => {
  it('returns confirmed and invalidates the cache', async () => {
    confirmSubmission.mockResolvedValue({ success: true, status: 'confirmed' })
    const res = await postConfirm(request({ token: TOKEN }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: 'confirmed' })
    expect(confirmSubmission).toHaveBeenCalledWith(TOKEN)
    expect(invalidateCache).toHaveBeenCalled()
  })

  it('does not invalidate the cache for another status', async () => {
    confirmSubmission.mockResolvedValue({ success: true, status: 'already_confirmed' })
    await postConfirm(request({ token: TOKEN }))
    expect(invalidateCache).not.toHaveBeenCalled()
  })
})
