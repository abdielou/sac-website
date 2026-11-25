'use client'

import { useState } from 'react'
import ExternalVideo from '@/components/ExternalVideo'

/**
 * Player for a `/media/<slug>` entry.
 *
 * An entry is an uploaded file (streamed from S3) or a video on an external
 * source such as YouTube or Facebook. The media page knows which one and
 * passes `videoUrl`. A blog post passes only the entry URL. In that case the
 * stream request fails for an external entry, and the player then reads the
 * entry metadata to find the video URL.
 */
export default function MediaPlayer({ url, videoUrl = null }) {
  const [error, setError] = useState(false)
  const [loading, setLoading] = useState(true)
  const [externalUrl, setExternalUrl] = useState(videoUrl)

  // Extract slug from /media/slug
  const slug = url.replace(/^.*\/media\//, '').replace(/\/$/, '')
  const streamUrl = `/api/media/${slug}/stream`

  const handleVideoError = async () => {
    try {
      const res = await fetch(`/api/media/${slug}/meta`)
      const meta = res.ok ? await res.json() : null
      if (meta?.videoUrl) {
        setExternalUrl(meta.videoUrl)
        return
      }
    } catch {
      /* fall through to the error state */
    }
    setError(true)
  }

  if (externalUrl) {
    return <ExternalVideo url={externalUrl} />
  }

  if (error) {
    return (
      <div className="w-full aspect-video bg-gray-900 flex items-center justify-center">
        <p className="text-white">Error al cargar el video</p>
        <button
          onClick={() => {
            setError(false)
            setLoading(true)
          }}
          className="ml-4 px-3 py-1 text-sm text-white bg-red-600 rounded"
        >
          Reintentar
        </button>
      </div>
    )
  }

  return (
    <div className="w-full">
      {loading && (
        <div className="w-full aspect-video bg-gray-900 flex items-center justify-center">
          <div className="w-8 h-8 border-4 border-white border-t-transparent rounded-full animate-spin" />
        </div>
      )}
      <video
        title="Video"
        controls
        preload="metadata"
        src={streamUrl}
        className={`w-full aspect-video ${loading ? 'hidden' : ''}`}
        onCanPlay={() => setLoading(false)}
        onError={() => void handleVideoError()}
      />
    </div>
  )
}
