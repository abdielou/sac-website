// app/api/membership/submission/route.js
import { NextResponse } from 'next/server'
import { getSubmission } from '../../../../lib/apps-script'
import { isValidSubmissionToken, NO_STORE_HEADERS } from '../../../../lib/submission-token'

const STATUSES = ['pending', 'already_confirmed', 'expired', 'superseded', 'not_found', 'error']

/**
 * POST /api/membership/submission
 * Public. Body: { token }. Returns the submitted data of a pending submission,
 * so the person can check it before they confirm. Changes nothing.
 */
export async function POST(request) {
  let body = null
  try {
    body = await request.json()
  } catch {
    body = null
  }
  const token = body && body.token
  if (!isValidSubmissionToken(token)) {
    return NextResponse.json({ status: 'invalid' }, { status: 400, headers: NO_STORE_HEADERS })
  }

  try {
    const result = await getSubmission(token)
    if (!result || result.success !== true || !STATUSES.includes(result.status)) {
      console.error('get_submission failed:', result && result.error)
      return NextResponse.json(
        { status: 'unavailable' },
        { status: 502, headers: NO_STORE_HEADERS }
      )
    }
    const payload =
      result.status === 'pending'
        ? { status: result.status, submission: result.submission }
        : { status: result.status }
    return NextResponse.json(payload, { status: 200, headers: NO_STORE_HEADERS })
  } catch (error) {
    console.error('get_submission error:', error.message)
    return NextResponse.json({ status: 'unavailable' }, { status: 502, headers: NO_STORE_HEADERS })
  }
}
