'use client'

import MediaPlayer from '@/components/MediaPlayer'
import ExternalVideo from '@/components/ExternalVideo'
import { getExternalVideo } from '@/lib/video-sources'

export { getYouTubeId, isYouTubeShort, youTubePosterUrl, youTubeEmbedUrl } from '@/lib/youtube'
export { getFacebookVideoUrl } from '@/lib/video-sources'

const ResponsiveReactPlayer = ({ url }) => {
  // YouTube and Facebook
  if (getExternalVideo(url)) {
    return <ExternalVideo url={url} />
  }

  // Internal media URLs
  if (url.includes('/media/')) {
    return <MediaPlayer url={url} />
  }

  // Fallback: link to the video
  return (
    <a href={url} target="_blank" rel="noopener noreferrer">
      {url}
    </a>
  )
}

export default ResponsiveReactPlayer
