// app/api/admin/create-workspace-account/route.js
import { errorDetails } from '@/lib/api-error'
import { auth } from '../../../../auth'
import { NextResponse } from 'next/server'
import { callAppsScript } from '../../../../lib/apps-script'
import { invalidateCache } from '../../../../lib/cache'
import { checkPermission } from '../../../../lib/api-permissions'
import { Actions } from '../../../../lib/permissions'

export const maxDuration = 60

/**
 * POST /api/admin/create-workspace-account
 *
 * Create a Google Workspace account for a member via Apps Script web app.
 *
 * Request body:
 * - email: string (required) - member's personal email
 * - firstName: string (required) - member's first name
 * - lastName: string (required) - member's last name (primer apellido)
 * - sacEmail: string (required) - selected workspace email (must end with @sociedadastronomia.com)
 * - initial: string (optional) - member's middle initial
 * - slastName: string (optional) - member's second last name (segundo apellido)
 * - phone: string (optional) - member's phone number
 */
export const POST = auth(async function POST(req) {
  if (!req.auth) {
    return NextResponse.json(
      { error: 'No autenticado', details: 'Authentication required' },
      { status: 401 }
    )
  }

  // Check permission to edit members
  const permissionError = checkPermission(req, Actions.EDIT_MEMBER)
  if (permissionError) {
    return permissionError
  }

  try {
    const body = await req.json()

    // Validate required fields
    const { email, firstName, lastName, sacEmail } = body
    if (!email || !firstName || !lastName || !sacEmail) {
      return NextResponse.json(
        {
          error: 'Campos requeridos faltantes',
          details: 'Required: email, firstName, lastName, sacEmail',
        },
        { status: 400 }
      )
    }

    // Validate sacEmail domain
    if (!sacEmail.endsWith('@sociedadastronomia.com')) {
      return NextResponse.json(
        {
          error: 'Email SAC no valido',
          details: 'sacEmail must end with @sociedadastronomia.com',
        },
        { status: 400 }
      )
    }

    const status = await callAppsScript(null, 'scan_status', {}, { timeout: 10000 })
    if (status.scanning) {
      return NextResponse.json({ error: 'OPERATION_IN_PROGRESS' }, { status: 409 })
    }

    // Fire-and-forget: Apps Script can take minutes (Workspace API + PDF emails).
    // Client polls /api/admin/scan/status until the script lock is released.
    callAppsScript(null, 'create_workspace_account', {
      email: body.email,
      firstName: body.firstName,
      initial: body.initial || '',
      lastName: body.lastName,
      slastName: body.slastName || '',
      sacEmail: body.sacEmail,
      phone: body.phone || '',
      sendWelcome: body.sendWelcome === true,
      sendCredentials: body.sendCredentials === true,
    })
      .then(() => invalidateCache())
      .catch(() => {})

    return NextResponse.json({
      success: true,
      started: true,
      sacEmail: body.sacEmail,
      message: 'Creación de cuenta iniciada',
    })
  } catch (error) {
    console.error('Error creating workspace account:', error)
    const isTimeout = error.name === 'AbortError'
    return NextResponse.json(
      {
        error: isTimeout ? 'Tiempo de espera agotado' : 'Error al crear cuenta de Workspace',
        details: errorDetails(error),
      },
      { status: isTimeout ? 504 : 500 }
    )
  }
})
