/**
 * External video sources that the site can embed. Articles and the media
 * section use the same list, so a source that works in one works in the other.
 *
 * This module has no client or server dependency.
 */
import { getYouTubeId, isYouTubeShort, youTubePosterUrl } from './youtube.js'

export function getFacebookVideoUrl(url) {
  // facebook.com/*/videos/ID, facebook.com/watch/?v=ID, fb.watch/ID
  const value = String(url || '')
  if (value.includes('facebook.com') || value.includes('fb.watch')) {
    return `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(value)}&show_text=false`
  }
  return null
}

/**
 * Identify the source of a video URL.
 *
 * @returns {{ provider: 'youtube', id: string, portrait: boolean }
 *   | { provider: 'facebook', embedUrl: string }
 *   | null} null if the site cannot embed the URL
 */
export function getExternalVideo(url) {
  const youtubeId = getYouTubeId(url)
  if (youtubeId) {
    return { provider: 'youtube', id: youtubeId, portrait: isYouTubeShort(url) }
  }

  const embedUrl = getFacebookVideoUrl(url)
  if (embedUrl) {
    return { provider: 'facebook', embedUrl }
  }

  return null
}

/** Display name of each provider. */
export const PROVIDER_LABELS = { youtube: 'YouTube', facebook: 'Facebook' }

/** Poster that the provider serves with no API key, or null. */
export function externalVideoPoster(video) {
  return video?.provider === 'youtube' ? youTubePosterUrl(video.id) : null
}

/**
 * Stricter check for a URL that an admin saves as a media entry: it must be
 * an http(s) URL on a host of a supported provider.
 */
export function parseMediaVideoUrl(url) {
  const value = String(url || '').trim()
  let parsed
  try {
    parsed = new URL(value)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null

  const host = parsed.hostname.toLowerCase()
  const onHost = (domain) => host === domain || host.endsWith(`.${domain}`)
  if (!['youtube.com', 'youtu.be', 'facebook.com', 'fb.watch'].some(onHost)) return null

  return getExternalVideo(value)
}
