'use client'

import { useState } from 'react'
import { parseMediaVideoUrl } from '@/lib/video-sources'

const inputClasses =
  'px-3 py-2 bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded-lg text-sm text-gray-900 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500'

/**
 * MediaLinkForm - Add a media entry from a link to a video on YouTube or
 * Facebook. No file is uploaded.
 *
 * YouTube supplies the title and the thumbnail. For another source the admin
 * types the title, and can upload a thumbnail later in the edit dialog.
 *
 * Dispatches 'media-uploaded' on window with { media }, the same event that
 * MediaUploadZone uses, so the list shows the new entry at once.
 */
export default function MediaLinkForm() {
  const [url, setUrl] = useState('')
  const [title, setTitle] = useState('')
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState(null)

  const trimmedUrl = url.trim()
  const video = parseMediaVideoUrl(trimmedUrl)
  const titleRequired = Boolean(video) && video.provider !== 'youtube'
  const canSubmit = Boolean(video) && (!titleRequired || Boolean(title.trim())) && !isSaving

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (!canSubmit) return

    setIsSaving(true)
    setError(null)
    try {
      const res = await fetch('/api/admin/media', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ videoUrl: trimmedUrl, title: title.trim() }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(body.error || `Error ${res.status}`)
      }
      window.dispatchEvent(new CustomEvent('media-uploaded', { detail: { media: body.entry } }))
      setUrl('')
      setTitle('')
    } catch (err) {
      setError(err.message || 'Error al agregar el video')
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <form onSubmit={handleSubmit} className="mt-4">
      <label
        htmlFor="media-link-url"
        className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
      >
        O agrega un video con un enlace de YouTube o Facebook
      </label>
      <div className="flex flex-col sm:flex-row gap-2">
        <input
          id="media-link-url"
          type="url"
          value={url}
          onChange={(e) => {
            setUrl(e.target.value)
            setError(null)
          }}
          placeholder="https://www.youtube.com/watch?v=..."
          className={`${inputClasses} flex-1 min-w-0`}
        />
        <input
          id="media-link-title"
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          aria-label="Titulo del video"
          placeholder={titleRequired ? 'Titulo (requerido)' : 'Titulo (opcional)'}
          maxLength={200}
          className={`${inputClasses} flex-1 min-w-0`}
        />
        <button
          type="submit"
          disabled={!canSubmit}
          className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
        >
          {isSaving ? 'Agregando...' : 'Agregar'}
        </button>
      </div>
      {trimmedUrl && !video && (
        <p className="mt-1 text-xs text-red-600 dark:text-red-400">
          El enlace no es valido. Usa un enlace de YouTube o Facebook.
        </p>
      )}
      {error && <p className="mt-1 text-xs text-red-600 dark:text-red-400">{error}</p>}
      <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
        {titleRequired
          ? 'Facebook no da el titulo ni la miniatura. Escribe el titulo y sube la miniatura en «Editar».'
          : 'YouTube da el titulo y la miniatura. Puedes cambiarlos en «Editar».'}
      </p>
    </form>
  )
}
