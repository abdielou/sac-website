// lib/api-error.js

/**
 * Error text for the `details` field of an API error response.
 *
 * Production returns undefined, and JSON drops the key. A caught error can
 * hold an upstream HTML page, a file path, or a configuration name. That
 * text belongs in the server log only. Log the error before you respond.
 *
 * @param {unknown} error - The caught value
 * @returns {string|undefined}
 */
export function errorDetails(error) {
  if (process.env.NODE_ENV === 'production') return undefined
  if (error == null) return undefined
  return error instanceof Error ? error.message : String(error)
}
