// app/api/admin/scan/status/route.js
import { errorDetails } from '@/lib/api-error'
import { auth } from '../../../../../auth'
import { NextResponse } from 'next/server'
import { callAppsScript } from '../../../../../lib/apps-script'

/**
 * GET /api/admin/scan/status
 *
 * Checks whether an inbox scan is currently running by probing the
 * Apps Script lock. Returns { scanning: true/false }.
 */
export const GET = auth(async function GET(req) {
  if (!req.auth) {
    return NextResponse.json(
      { error: 'No autenticado', details: 'Authentication required' },
      { status: 401 }
    )
  }

  try {
    const result = await callAppsScript(null, 'scan_status', {}, { timeout: 10000 })
    return NextResponse.json(result)
  } catch (error) {
    console.error('Error reading scan status:', error)
    return NextResponse.json(
      { error: 'Error al verificar estado', details: errorDetails(error) },
      { status: 500 }
    )
  }
})
