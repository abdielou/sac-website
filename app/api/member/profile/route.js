// app/api/member/profile/route.js
import { errorDetails } from '@/lib/api-error'
import { auth } from '../../../../auth'
import { NextResponse, after } from 'next/server'
import { getMemberByEmail, updateMemberProfile } from '../../../../lib/google-sheets'
import { uploadPhoto } from '../../../../lib/google-drive'
import { notifyPhotoUpload } from '../../../../lib/apps-script'
import { generateVerifyToken } from '../../../../lib/id-card/verifyToken'
import { sanitizeMemberProfileFields } from '../../../../lib/member-profile-fields'
import { checkMemberAccess } from '../../../../lib/api-permissions'

/**
 * GET /api/member/profile
 * Returns the authenticated member's own profile data.
 * Email is always taken from the session (scope guard).
 */
export const GET = auth(async function GET(req) {
  if (!req.auth) {
    return NextResponse.json(
      { error: 'No autenticado', details: 'Authentication required' },
      { status: 401 }
    )
  }

  try {
    // Prefer SAC email (stored in JWT at sign-in) over generic session email.
    // This handles members who signed in with a personal Gmail account but are
    // registered in the sheet under their SAC @sociedadastronomia.com email.
    const email = req.auth.user?.sacEmail?.toLowerCase() || req.auth.user.email?.toLowerCase()
    if (!email) {
      return NextResponse.json(
        { error: 'No autenticado', details: 'No email in session' },
        { status: 401 }
      )
    }

    const accessError = await checkMemberAccess(req)
    if (accessError) return accessError

    const member = await getMemberByEmail(email)
    if (!member) {
      return NextResponse.json({ error: 'Perfil no encontrado' }, { status: 404 })
    }

    // Build profile response, stripping internal fields
    // Also strip 'sheetEmail' (sheet personal email) so clients always use sacEmail
    const { _raw, id, email: sheetEmail, sacEmail: _memberSacEmail, ...profileFields } = member
    const photoUrl = member.photoFileId
      ? `/api/member/photo/${encodeURIComponent(email)}?photoFileId=${encodeURIComponent(member.photoFileId)}`
      : null

    return NextResponse.json({
      ...profileFields,
      familyMembers: member.familyMembers || [],
      familyMemberPhotos: member.familyMemberPhotos || {},
      photoUrl,
      sacEmail: email,
      isAdmin: req.auth.user?.isAdmin || false,
      verifyToken: generateVerifyToken(member.email),
    })
  } catch (error) {
    console.error('Error fetching member profile:', error)
    return NextResponse.json(
      { error: 'Error al obtener perfil', details: errorDetails(error) },
      { status: 500 }
    )
  }
})

/** Max photo upload size: 5MB */
const MAX_PHOTO_SIZE = 5 * 1024 * 1024

/**
 * Allowed fields that a member can update via PUT.
 * Maps body field names to the keys expected by updateMemberProfile.
 */
const ALLOWED_FIELDS = [
  'firstName',
  'initial',
  'lastName',
  'town',
  'postalAddress',
  'zipcode',
  'telescopeModel',
  'otherEquipment',
  'familyGroup',
]

/**
 * PUT /api/member/profile
 * Update the authenticated member's own profile.
 * Accepts multipart/form-data (with optional photo) or application/json (fields only).
 * Email is always taken from the session (scope guard).
 */
export const PUT = auth(async function PUT(req) {
  if (!req.auth) {
    return NextResponse.json(
      { error: 'No autenticado', details: 'Authentication required' },
      { status: 401 }
    )
  }

  try {
    const email = req.auth.user?.sacEmail?.toLowerCase() || req.auth.user.email?.toLowerCase()
    if (!email) {
      return NextResponse.json(
        { error: 'No autenticado', details: 'No email in session' },
        { status: 401 }
      )
    }

    const accessError = await checkMemberAccess(req)
    if (accessError) return accessError

    let fields = {}
    let photoFile = null
    // Track whether a photo was uploaded in THIS request, and whether it was the
    // member's first photo — used to fire an admin notification after a successful save.
    let photoUploaded = false
    let isFirstUpload = false

    const contentType = req.headers.get('content-type') || ''

    if (contentType.includes('multipart/form-data')) {
      // Parse multipart form data
      const formData = await req.formData()
      photoFile = formData.get('photo')
      const fieldsStr = formData.get('fields')
      if (fieldsStr) {
        try {
          fields = JSON.parse(fieldsStr)
        } catch {
          return NextResponse.json({ error: 'Formato de campos invalido' }, { status: 400 })
        }
      }
    } else {
      // JSON body (fields only, no photo)
      fields = await req.json()
    }

    // Validate photo if present
    if (photoFile && photoFile.size > 0) {
      if (photoFile.size > MAX_PHOTO_SIZE) {
        return NextResponse.json({ error: 'Archivo muy grande (maximo 5MB)' }, { status: 400 })
      }

      const photoMime = photoFile.type || ''
      if (!photoMime.startsWith('image/')) {
        return NextResponse.json({ error: 'El archivo debe ser una imagen' }, { status: 400 })
      }

      // Upload photo to Drive (backup existing photoFileId before replacing)
      const member = await getMemberByEmail(email)
      const arrayBuffer = await photoFile.arrayBuffer()
      const buffer = Buffer.from(arrayBuffer)
      const fileId = await uploadPhoto(email, buffer, photoMime, {
        currentPhotoFileId: member?.photoFileId || undefined,
      })

      // Include photoFileId in the fields to update
      fields.photoFileId = fileId

      // First upload vs. update is determined by whether a photo existed BEFORE this upload.
      photoUploaded = true
      isFirstUpload = !member?.photoFileId
    }

    // Whitelist allowed keys, then sanitize all text values
    const allowedPayload = {}
    for (const key of ALLOWED_FIELDS) {
      if (fields[key] !== undefined) {
        allowedPayload[key] = fields[key]
      }
    }
    if (fields.photoFileId) {
      allowedPayload.photoFileId = fields.photoFileId
    }

    const sanitizedFields = sanitizeMemberProfileFields(allowedPayload)

    // Check there's something to update
    if (Object.keys(sanitizedFields).length === 0) {
      return NextResponse.json(
        { error: 'No se proporcionaron campos para actualizar' },
        { status: 400 }
      )
    }

    await updateMemberProfile(email, sanitizedFields)

    // Return updated profile
    const updatedMember = await getMemberByEmail(email)
    if (!updatedMember) {
      return NextResponse.json({ error: 'Perfil no encontrado' }, { status: 404 })
    }

    // Both the Drive upload and the sheet update succeeded — fire the admin
    // notification only if a photo was part of this request. Best-effort: runs
    // after the response is sent (via `after`) so it adds no latency and a failure
    // can never break the member's save.
    if (photoUploaded) {
      const memberName =
        [updatedMember.firstName, updatedMember.lastName].filter(Boolean).join(' ').trim() || email
      after(async () => {
        try {
          await notifyPhotoUpload(memberName, isFirstUpload)
        } catch (err) {
          console.error('Photo upload notification failed (non-fatal):', err)
        }
      })
    }

    const { _raw, id, ...profileFields } = updatedMember
    const photoUrl = updatedMember.photoFileId
      ? `/api/member/photo/${encodeURIComponent(email)}?v=${encodeURIComponent(updatedMember.photoFileId)}`
      : null

    return NextResponse.json({
      ...profileFields,
      photoUrl,
      isAdmin: req.auth.user?.isAdmin || false,
    })
  } catch (error) {
    console.error('Error updating member profile:', error)
    return NextResponse.json(
      { error: 'Error al actualizar perfil', details: errorDetails(error) },
      { status: 500 }
    )
  }
})
