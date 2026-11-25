/**
 * YouTube URL helpers. This module has no client or server dependency, so
 * components and API routes can both import it.
 */

export function getYouTubeId(url) {
  // youtu.be/ID, youtube.com/watch?v=ID, youtube.com/embed/ID,
  // youtube.com/shorts/ID, youtube.com/live/ID
  // prettier-ignore
  const match = String(url || '').match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|shorts\/|live\/))([a-zA-Z0-9_-]{11})/)
  return match ? match[1] : null
}

export function isYouTubeShort(url) {
  return String(url || '').includes('youtube.com/shorts/')
}

/** Poster served by YouTube for every public video. */
export function youTubePosterUrl(videoId) {
  return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`
}

/** Privacy-friendly embed host, only requested after the reader asks for it. */
export function youTubeEmbedUrl(videoId) {
  return `https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1`
}

/** Canonical watch URL, used for the oEmbed title lookup. */
export function youTubeWatchUrl(videoId) {
  return `https://www.youtube.com/watch?v=${videoId}`
}

/**
 * Get the title of a public video from the YouTube oEmbed endpoint. It needs
 * no API key. Returns null if the video is private, deleted, or unreachable.
 */
export async function fetchYouTubeTitle(videoId, fetchImpl = fetch) {
  try {
    const endpoint = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(
      youTubeWatchUrl(videoId)
    )}`
    const res = await fetchImpl(endpoint, { signal: AbortSignal.timeout(5000) })
    if (!res.ok) return null
    const data = await res.json()
    return typeof data.title === 'string' && data.title.trim() ? data.title.trim() : null
  } catch {
    return null
  }
}
