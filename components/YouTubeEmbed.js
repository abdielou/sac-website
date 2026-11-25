'use client'

import { useState } from 'react'
import { youTubeEmbedUrl, youTubePosterUrl } from '@/lib/youtube'

/**
 * Markdown wraps a lone component in a `<p>`, and a `<div>` is not valid there.
 * Every container is therefore a `<span class="block">`, which lays out the same
 * way but keeps the HTML valid and stops the hydration mismatch.
 */
export const ASPECT_BOX = 'block relative pb-[56.25%] h-0'
/** Shorts are 9:16, so a 16:9 box shows large black bars. */
const PORTRAIT_BOX = 'block relative pb-[177.78%] h-0'
/**
 * The width cap lives on a wrapper, not on the box. A percentage padding-bottom
 * resolves against the parent width, so a max-width on the box itself is ignored
 * by the padding and the box grows to the full column height.
 */
const PORTRAIT_WRAP = 'block max-w-[360px] mx-auto'
export const FRAME = 'absolute top-0 left-0 w-full h-full'

/**
 * Click-to-load facade.
 *
 * 24 article pages shipped an eager YouTube iframe, each pulling 700KB to 1.2MB
 * of player bundle on the main thread while the article was still loading. The
 * facade ships a single poster image instead and mounts the real player on the
 * first click, which also plays the video, so the reader still needs one click.
 * The aspect box is unchanged, so there is no layout shift either way.
 */
export default function YouTubeEmbed({ videoId, portrait = false }) {
  const [playing, setPlaying] = useState(false)
  const box = portrait ? PORTRAIT_BOX : ASPECT_BOX
  const wrap = (content) => (portrait ? <span className={PORTRAIT_WRAP}>{content}</span> : content)

  if (playing) {
    return wrap(
      <span className={box}>
        <iframe
          className={FRAME}
          src={youTubeEmbedUrl(videoId)}
          title="YouTube video"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
          allowFullScreen
          loading="lazy"
        />
      </span>
    )
  }

  return wrap(
    <span className={`${box} not-prose`}>
      <button
        type="button"
        onClick={() => setPlaying(true)}
        aria-label="Reproducir el video de YouTube"
        className={`${FRAME} group flex items-center justify-center bg-black cursor-pointer`}
      >
        {/* i.ytimg.com is not a configured next/image remote pattern, and the
            poster is already sized by YouTube, so a raw img is correct here. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={youTubePosterUrl(videoId)}
          alt=""
          loading="lazy"
          decoding="async"
          className="absolute top-0 left-0 object-cover w-full h-full m-0"
        />
        <span className="relative flex items-center justify-center w-16 h-16 rounded-full bg-black/60 group-hover:bg-black/80">
          <svg
            className="w-8 h-8 ml-1 text-white"
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
            focusable="false"
          >
            <path d="M8 5v14l11-7z" />
          </svg>
        </span>
      </button>
    </span>
  )
}
