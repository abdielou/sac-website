import { errorDetails } from '@/lib/api-error'
import { auth } from '../../../../../auth'
import { revalidatePath } from 'next/cache'
import { NextResponse } from 'next/server'
import { getArticle, updateArticle, deleteArticle } from '@/lib/articles'
import { checkPermission, checkReadAccess } from '../../../../../lib/api-permissions'
import { Actions } from '../../../../../lib/permissions'

/**
 * GET /api/admin/articles/[...slug]
 *
 * Retrieve a single article by slug (e.g., 2024/01/15/my-article)
 * Requires read_articles permission.
 */
export const GET = auth(async function GET(req, { params }) {
  if (!req.auth) {
    return NextResponse.json(
      { error: 'No autenticado', details: 'Authentication required' },
      { status: 401 }
    )
  }

  // Permission check — reading articles (including drafts) requires read_articles
  const readError = checkReadAccess(req, 'articles')
  if (readError) return readError

  try {
    const resolvedParams = await params
    const slug = resolvedParams.slug.join('/')
    const article = await getArticle(slug)

    if (!article) {
      return NextResponse.json({ error: 'Articulo no encontrado' }, { status: 404 })
    }

    return NextResponse.json({ article })
  } catch (error) {
    // Check if it's a "not found" error from the S3 layer
    if (error.message?.includes('not found')) {
      return NextResponse.json({ error: 'Articulo no encontrado' }, { status: 404 })
    }
    console.error('Error fetching article:', error)
    return NextResponse.json(
      { error: 'Error interno del servidor', details: errorDetails(error) },
      { status: 500 }
    )
  }
})

/**
 * PUT /api/admin/articles/[...slug]
 *
 * Update an existing article
 */
export const PUT = auth(async function PUT(req, { params }) {
  if (!req.auth) {
    return NextResponse.json(
      { error: 'No autenticado', details: 'Authentication required' },
      { status: 401 }
    )
  }

  // Check permission to edit articles
  const permissionError = checkPermission(req, Actions.EDIT_ARTICLE)
  if (permissionError) {
    return permissionError
  }

  try {
    const resolvedParams = await params
    const slug = resolvedParams.slug.join('/')
    const updates = await req.json()

    const article = await updateArticle(slug, updates)

    // Revalidate aggregate pages, homepage, and the specific article page
    revalidatePath('/blog')
    revalidatePath('/tags')
    revalidatePath('/')
    revalidatePath('/feed.xml')
    revalidatePath(`/blog/${slug}`)

    return NextResponse.json({ article })
  } catch (error) {
    if (error.message?.includes('not found')) {
      return NextResponse.json({ error: 'Articulo no encontrado' }, { status: 404 })
    }
    // Validation failure from assertPublishable: the editor's fault, not ours.
    if (error.message?.includes('al menos una etiqueta')) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }
    console.error('Error updating article:', error)
    return NextResponse.json(
      { error: 'Error interno del servidor', details: errorDetails(error) },
      { status: 500 }
    )
  }
})

/**
 * DELETE /api/admin/articles/[...slug]
 *
 * Delete an article by slug
 */
export const DELETE = auth(async function DELETE(req, { params }) {
  if (!req.auth) {
    return NextResponse.json(
      { error: 'No autenticado', details: 'Authentication required' },
      { status: 401 }
    )
  }

  // Check permission to delete articles
  const permissionError = checkPermission(req, Actions.DELETE_ARTICLE)
  if (permissionError) {
    return permissionError
  }

  try {
    const resolvedParams = await params
    const slug = resolvedParams.slug.join('/')

    await deleteArticle(slug)

    // Revalidate aggregate pages and homepage
    revalidatePath('/blog')
    revalidatePath('/tags')
    revalidatePath('/')
    revalidatePath('/feed.xml')

    return NextResponse.json({ deleted: true, slug })
  } catch (error) {
    if (error.message?.includes('not found')) {
      return NextResponse.json({ error: 'Articulo no encontrado' }, { status: 404 })
    }
    console.error('Error deleting article:', error)
    return NextResponse.json(
      { error: 'Error interno del servidor', details: errorDetails(error) },
      { status: 500 }
    )
  }
})
