'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { isValidSubmissionToken } from '@/lib/submission-token'

const MEMBERSHIP_LINK = { href: '/membership', text: 'Ir a la página de membresía' }
const DONATE_LINK = { href: '/donate', text: 'Enviar el donativo' }

export const MESSAGES = {
  confirmed: {
    title: '¡Gracias! Confirmamos tu formulario.',
    body: 'Si ya enviaste el donativo, te enviaremos un correo cuando activemos tu membresía.',
    link: DONATE_LINK,
  },
  already_confirmed: {
    title: 'Este formulario ya fue confirmado.',
    body: 'No necesitas hacer nada más.',
  },
  expired: {
    title: 'Este enlace venció.',
    body: 'Envía el formulario de membresía de nuevo para recibir un enlace nuevo.',
    link: MEMBERSHIP_LINK,
  },
  superseded: {
    title: 'Este enlace ya no es válido.',
    body: 'Enviaste un formulario más reciente. Usa el enlace del correo más reciente.',
  },
  not_found: {
    title: 'Enlace inválido.',
    body: 'Copia el enlace completo del correo, o envía el formulario de membresía de nuevo.',
    link: MEMBERSHIP_LINK,
  },
  error: {
    title: 'No pudimos procesar tu formulario.',
    body: 'Nuestro equipo recibió un aviso y se comunicará contigo.',
  },
  unavailable: {
    title: 'El servicio no está disponible en este momento.',
    body: 'Intenta de nuevo más tarde con el mismo enlace.',
  },
}

export function readTokenFromHash(hash) {
  const match = /(?:^#|&)token=([^&]+)/.exec(hash || '')
  if (!match) return ''
  // A malformed escape must not throw before the token leaves the URL.
  try {
    return decodeURIComponent(match[1])
  } catch {
    return ''
  }
}

async function post(url, token) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  })
  const body = await res.json().catch(() => ({}))
  if (res.status === 400) return { status: 'not_found' }
  if (!res.ok) return { status: 'unavailable' }
  return body
}

function resultStatus(status) {
  return MESSAGES[status] ? status : 'unavailable'
}

export default function ConfirmContent() {
  const [token, setToken] = useState('')
  const [state, setState] = useState({ phase: 'loading' })
  // StrictMode runs the effect twice in development. The first run clears the
  // hash, so a second run must not read it again or fetch again.
  const started = useRef(false)

  useEffect(() => {
    if (started.current) return
    started.current = true
    const found = readTokenFromHash(window.location.hash)
    // Keep the token out of the address bar, the history, and analytics.
    // Next.js patches history.replaceState in a router effect, and that parent
    // effect runs after this one. Wait one tick, so the router learns the new
    // URL. Otherwise it puts the token back on its next update.
    setTimeout(() => window.history.replaceState(null, '', window.location.pathname), 0)
    if (!isValidSubmissionToken(found)) {
      setState({ phase: 'result', status: 'not_found' })
      return
    }
    setToken(found)
    post('/api/membership/submission', found)
      .then((body) => {
        if (body.status === 'pending') {
          setState({ phase: 'review', submission: body.submission || {} })
        } else {
          setState({ phase: 'result', status: resultStatus(body.status) })
        }
      })
      .catch(() => setState({ phase: 'result', status: 'unavailable' }))
  }, [])

  async function onConfirm() {
    setState((current) => ({ ...current, phase: 'confirming' }))
    try {
      const body = await post('/api/membership/confirm', token)
      setState({ phase: 'result', status: resultStatus(body.status) })
    } catch {
      setState({ phase: 'result', status: 'unavailable' })
    }
  }

  return (
    <div className="divide-y divide-gray-200 dark:divide-gray-700">
      <div className="pt-6 pb-8 space-y-2 md:space-y-5">
        <h1 className="text-3xl font-extrabold leading-9 tracking-tight text-gray-900 dark:text-gray-100 sm:text-4xl sm:leading-10 md:text-6xl md:leading-14">
          Confirma tu formulario
        </h1>
      </div>
      <div className="py-6 prose dark:prose-dark max-w-none">
        {state.phase === 'loading' && <p>Cargando…</p>}
        {(state.phase === 'review' || state.phase === 'confirming') && (
          <Review
            submission={state.submission}
            busy={state.phase === 'confirming'}
            onConfirm={onConfirm}
          />
        )}
        {state.phase === 'result' && <Result status={state.status} />}
      </div>
    </div>
  )
}

function Review({ submission, busy, onConfirm }) {
  const name = [submission.firstName, submission.initial, submission.lastNames]
    .filter(Boolean)
    .join(' ')
  const address = [submission.postalAddress, submission.town, submission.zipcode]
    .filter(Boolean)
    .join(', ')
  const rows = [
    ['Propósito', submission.purpose],
    ['Nombre', name],
    ['Teléfono', submission.phone],
    ['Dirección postal', address],
  ]
  return (
    <>
      <p>Revisa los datos que recibimos. Si son correctos, oprime “Confirmar”.</p>
      <dl>
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt className="font-semibold text-gray-900 dark:text-gray-100">{label}</dt>
            <dd>{value || '—'}</dd>
          </div>
        ))}
      </dl>
      <p>Si no enviaste este formulario, cierra esta página. No se hará ningún cambio.</p>
      <button
        type="button"
        onClick={onConfirm}
        disabled={busy}
        className="px-4 py-2 font-medium text-white rounded-md bg-primary-500 hover:bg-primary-600 disabled:opacity-50"
      >
        {busy ? 'Confirmando…' : 'Confirmar'}
      </button>
    </>
  )
}

function Result({ status }) {
  const message = MESSAGES[status]
  return (
    <>
      <p className="font-semibold">{message.title}</p>
      <p>{message.body}</p>
      {message.link && <Link href={message.link.href}>{message.link.text}</Link>}
    </>
  )
}
