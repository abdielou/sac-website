// test/membership-confirm-page.test.js
// The confirmation page: reads the token from the fragment, removes it from the
// URL, shows the data, and confirms only on a button click.

import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import ConfirmContent, {
  readTokenFromHash,
  MESSAGES,
} from '../app/membership/confirm/ConfirmContent'

global.React = React
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const TOKEN = 'b'.repeat(43)
const SUBMISSION = {
  purpose: 'Nuevo miembro',
  firstName: 'Ana',
  initial: 'M',
  lastNames: 'Rivera Soto',
  phone: '787-555-0101',
  postalAddress: 'PO Box 1',
  town: 'Ponce',
  zipcode: '00716',
}
const reply = (status, body) =>
  Promise.resolve({ ok: status < 400, status, json: async () => body })

let container
let root

async function renderAt(url, { strict = false } = {}) {
  window.history.replaceState(null, '', url)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root.render(
      strict ? (
        <React.StrictMode>
          <ConfirmContent />
        </React.StrictMode>
      ) : (
        <ConfirmContent />
      )
    )
  })
  await act(async () => {})
}

afterEach(() => {
  if (root) act(() => root.unmount())
  if (container) container.remove()
  root = undefined
  container = undefined
  delete global.fetch
})

describe('readTokenFromHash', () => {
  it('reads the token from the fragment', () => {
    expect(readTokenFromHash(`#token=${TOKEN}`)).toBe(TOKEN)
    expect(readTokenFromHash('')).toBe('')
    expect(readTokenFromHash('#other=1')).toBe('')
  })

  it('returns an empty string for a malformed percent escape', () => {
    expect(readTokenFromHash('#token=%E0%A4%A')).toBe('')
  })
})

describe('confirm page', () => {
  it('renders on each request, so the no-store header stays', () => {
    const source = require('fs').readFileSync(
      require('path').join(__dirname, '../app/membership/confirm/page.js'),
      'utf8'
    )
    expect(source).toMatch(/export const dynamic = 'force-dynamic'/)
  })
})

describe('ConfirmContent', () => {
  it('removes the token from the URL and shows the data with a button', async () => {
    global.fetch = jest.fn(() => reply(200, { status: 'pending', submission: SUBMISSION }))

    await renderAt(`/membership/confirm#token=${TOKEN}`)

    expect(window.location.hash).toBe('')
    expect(window.location.pathname).toBe('/membership/confirm')
    expect(global.fetch).toHaveBeenCalledWith(
      '/api/membership/submission',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ token: TOKEN }) })
    )
    expect(container.textContent).toContain('Ana M Rivera Soto')
    expect(container.textContent).toContain('PO Box 1')
    expect(container.textContent).toContain('Ponce')
    expect(container.textContent).toContain('787-555-0101')
    expect(container.querySelector('button').textContent).toBe('Confirmar')
    expect(global.fetch).toHaveBeenCalledTimes(1)
  })

  it('confirms only after the button click', async () => {
    global.fetch = jest
      .fn()
      .mockImplementationOnce(() => reply(200, { status: 'pending', submission: SUBMISSION }))
      .mockImplementationOnce(() => reply(200, { status: 'confirmed' }))
    await renderAt(`/membership/confirm#token=${TOKEN}`)

    await act(async () => {
      container.querySelector('button').click()
    })
    await act(async () => {})

    expect(global.fetch).toHaveBeenLastCalledWith(
      '/api/membership/confirm',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ token: TOKEN }) })
    )
    expect(container.textContent).toContain(MESSAGES.confirmed.title)
    expect(container.querySelector('button')).toBeNull()
  })

  it.each(['already_confirmed', 'expired', 'superseded', 'not_found', 'error'])(
    'shows the message for %s and no button',
    async (status) => {
      global.fetch = jest.fn(() => reply(200, { status }))
      await renderAt(`/membership/confirm#token=${TOKEN}`)
      expect(container.textContent).toContain(MESSAGES[status].title)
      expect(container.querySelector('button')).toBeNull()
    }
  )

  it('shows not_found without a request when the token is missing', async () => {
    global.fetch = jest.fn()
    await renderAt('/membership/confirm')
    expect(global.fetch).not.toHaveBeenCalled()
    expect(container.textContent).toContain(MESSAGES.not_found.title)
  })

  it('shows unavailable when the endpoint fails', async () => {
    global.fetch = jest.fn(() => reply(502, { status: 'unavailable' }))
    await renderAt(`/membership/confirm#token=${TOKEN}`)
    expect(container.textContent).toContain(MESSAGES.unavailable.title)
  })

  it('survives StrictMode double effects: one fetch, never shows not_found', async () => {
    let resolveFetch
    global.fetch = jest.fn(
      () =>
        new Promise((resolve) => {
          resolveFetch = () =>
            resolve({
              ok: true,
              status: 200,
              json: async () => ({ status: 'pending', submission: SUBMISSION }),
            })
        })
    )
    await renderAt(`/membership/confirm#token=${TOKEN}`, { strict: true })
    // Before the fetch resolves, the page must still be loading.
    expect(container.textContent).not.toContain(MESSAGES.not_found.title)
    expect(container.textContent).toContain('Cargando')
    await act(async () => {
      resolveFetch()
    })
    await act(async () => {})
    expect(global.fetch).toHaveBeenCalledTimes(1)
    expect(container.textContent).not.toContain(MESSAGES.not_found.title)
    expect(container.textContent).toContain('Ana M Rivera Soto')
    expect(container.querySelector('button').textContent).toBe('Confirmar')
  })

  it('shows unavailable when the request rejects', async () => {
    global.fetch = jest.fn(() => Promise.reject(new Error('network')))
    await renderAt(`/membership/confirm#token=${TOKEN}`)
    expect(container.textContent).toContain(MESSAGES.unavailable.title)
    expect(container.querySelector('button')).toBeNull()
  })

  it('handles a non-JSON response body', async () => {
    global.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: async () => {
          throw new SyntaxError('Unexpected token <')
        },
      })
    )
    await renderAt(`/membership/confirm#token=${TOKEN}`)
    expect(container.textContent).toContain(MESSAGES.unavailable.title)
    expect(container.querySelector('button')).toBeNull()
  })
})
