// app/api/membership/confirm/route.js
import { NextResponse } from 'next/server'
import { confirmSubmission } from '../../../../lib/apps-script'
import { invalidateCache } from '../../../../lib/cache'
import { isValidSubmissionToken, NO_STORE_HEADERS } from '../../../../lib/submission-token'

// A confirmation can run the onboarding cascade (account creation, emails).
export const maxDuration = 60

const STATUSES = ['confirmed', 'already_confirmed', 'expired', 'superseded', 'not_found', 'error']

/**
 * POST /api/membership/confirm
 * Public. Body: { token }. Confirms a membership form submission. Apps Script
 * checks the token, writes CLEAN, and matches earlier payments.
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
    const result = await confirmSubmission(token)
    if (!result || result.success !== true || !STATUSES.includes(result.status)) {
      console.error('confirm_submission failed:', result && result.error)
      return NextResponse.json(
        { status: 'unavailable' },
        { status: 502, headers: NO_STORE_HEADERS }
      )
    }
    if (result.status === 'confirmed') invalidateCache()
    return NextResponse.json({ status: result.status }, { status: 200, headers: NO_STORE_HEADERS })
  } catch (error) {
    console.error('confirm_submission error:', error.message)
    return NextResponse.json({ status: 'unavailable' }, { status: 502, headers: NO_STORE_HEADERS })
  }
}
