'use client'

import YouTubeEmbed, { ASPECT_BOX, FRAME } from '@/components/YouTubeEmbed'
import { getExternalVideo } from '@/lib/video-sources'

/**
 * Embed for a video on an external source (YouTube, Facebook). Renders
 * nothing if the site cannot embed the URL.
 */
export default function ExternalVideo({ url }) {
  const video = getExternalVideo(url)

  if (video?.provider === 'youtube') {
    return <YouTubeEmbed videoId={video.id} portrait={video.portrait} />
  }

  if (video?.provider === 'facebook') {
    return (
      <span className={ASPECT_BOX}>
        <iframe
          className={FRAME}
          src={video.embedUrl}
          title="Facebook video"
          allow="autoplay; clipboard-write; encrypted-media; picture-in-picture; web-share"
          allowFullScreen
          loading="lazy"
        />
      </span>
    )
  }

  return null
}
