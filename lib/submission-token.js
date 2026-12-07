// lib/submission-token.js
// Shared by the confirmation page and its two API routes.

// The Apps Script makes a 43-character base64url token (32 bytes, no padding).
export const SUBMISSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/

export function isValidSubmissionToken(token) {
  return typeof token === 'string' && SUBMISSION_TOKEN_PATTERN.test(token)
}

// The token is a secret. Keep the responses out of caches and send no Referer.
export const NO_STORE_HEADERS = Object.freeze({
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
})

// Read the token from a JSON request body. Returns the token when it is valid.
// Returns null for malformed JSON, a missing body, a wrong type, or a bad format.
export async function readSubmissionToken(request) {
  try {
    const body = await request.json()
    const token = body && body.token
    return isValidSubmissionToken(token) ? token : null
  } catch {
    return null
  }
}
