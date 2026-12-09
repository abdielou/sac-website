// errorDetails: error text reaches the client only outside production.
// The route sweep keeps every API catch block on the helper.

import fs from 'fs'
import path from 'path'
import { errorDetails } from '../lib/api-error'

const HTML_ERROR = '<!DOCTYPE html><html><body><h1>502 Bad Gateway</h1></body></html>'

function withNodeEnv(value, fn) {
  const previous = process.env.NODE_ENV
  process.env.NODE_ENV = value
  try {
    return fn()
  } finally {
    process.env.NODE_ENV = previous
  }
}

describe('errorDetails', () => {
  test('returns nothing in production', () => {
    withNodeEnv('production', () => {
      expect(errorDetails(new Error(HTML_ERROR))).toBeUndefined()
      expect(errorDetails('plain string')).toBeUndefined()
    })
  })

  test('a production response body carries no details key', () => {
    withNodeEnv('production', () => {
      const body = JSON.stringify({ error: 'Error', details: errorDetails(new Error(HTML_ERROR)) })
      expect(JSON.parse(body)).toEqual({ error: 'Error' })
    })
  })

  test('returns the message outside production', () => {
    withNodeEnv('development', () => {
      expect(errorDetails(new Error('unauthorized_client'))).toBe('unauthorized_client')
      expect(errorDetails('plain string')).toBe('plain string')
      expect(errorDetails(null)).toBeUndefined()
    })
  })
})

function listJsFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return listJsFiles(full)
    return entry.name.endsWith('.js') ? [full] : []
  })
}

describe('API routes', () => {
  const root = path.join(__dirname, '..')
  const files = [
    ...listJsFiles(path.join(root, 'app', 'api')),
    ...listJsFiles(path.join(root, 'pages', 'api')),
  ]

  // A caught error must never go straight into a response field.
  const RAW_ERROR = /\b(details|error|message)\s*:\s*[^,\n]*\b(error|err|e)\b\??\.(message|stack)\b/
  const RAW_STRING = /\b(details|error|message)\s*:\s*[^,\n]*String\((error|err|e)\)/

  test('finds the route files', () => {
    expect(files.length).toBeGreaterThan(40)
  })

  test('no route sends a caught error message to the client', () => {
    const offenders = []
    for (const file of files) {
      const lines = fs.readFileSync(file, 'utf8').split('\n')
      let errorCodeBranch = false
      lines.forEach((line, i) => {
        // Branches on a known error code return a message written for the user.
        if (/^\s*if \(/.test(line)) {
          errorCodeBranch =
            /\.code === '/.test(line) || /\.message\?\.includes\('al menos/.test(line)
        } else if (/^\s*console\.error/.test(line)) {
          errorCodeBranch = false
          return
        }
        if (errorCodeBranch) return
        if (RAW_ERROR.test(line) || RAW_STRING.test(line)) {
          offenders.push(`${path.relative(root, file)}:${i + 1}: ${line.trim()}`)
        }
      })
    }
    expect(offenders).toEqual([])
  })
})
