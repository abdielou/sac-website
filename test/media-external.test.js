jest.mock('@aws-sdk/client-s3', () => require('./helpers/s3-mock').clientS3Mock())

const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const { routeSend, sentInputs, sentCount, jsonBody } = require('./helpers/s3-mock')
const {
  getYouTubeId,
  isYouTubeShort,
  youTubePosterUrl,
  fetchYouTubeTitle,
} = require('@/lib/youtube')

global.React = React

const { getExternalVideo, parseMediaVideoUrl, externalVideoPoster } = require('@/lib/video-sources')

const FACEBOOK_URL = 'https://www.facebook.com/sociedad.astronomia/videos/1234567890'

const youtubeEntry = {
  slug: 'eclipse-total',
  title: 'Eclipse total',
  description: null,
  videoUrl: 'https://www.youtube.com/watch?v=So1dSmNAcBQ',
  provider: 'youtube',
  thumbnail: 'https://i.ytimg.com/vi/So1dSmNAcBQ/hqdefault.jpg',
  duration: null,
  publishedAt: '2026-11-25T12:00:00.000Z',
}

describe('YouTube helpers', () => {
  test('reads the video ID from each URL form', () => {
    expect(getYouTubeId('https://www.youtube.com/watch?v=So1dSmNAcBQ')).toBe('So1dSmNAcBQ')
    expect(getYouTubeId('https://youtu.be/So1dSmNAcBQ')).toBe('So1dSmNAcBQ')
    expect(getYouTubeId('https://www.youtube.com/shorts/So1dSmNAcBQ')).toBe('So1dSmNAcBQ')
    expect(getYouTubeId('https://example.com/watch?v=So1dSmNAcBQ')).toBeNull()
    expect(getYouTubeId(undefined)).toBeNull()
  })

  test('identifies a Short', () => {
    expect(isYouTubeShort('https://www.youtube.com/shorts/So1dSmNAcBQ')).toBe(true)
    expect(isYouTubeShort('https://www.youtube.com/watch?v=So1dSmNAcBQ')).toBe(false)
  })

  test('fetchYouTubeTitle returns the oEmbed title', async () => {
    const fetchImpl = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ title: '  Eclipse total  ' }),
    })

    await expect(fetchYouTubeTitle('So1dSmNAcBQ', fetchImpl)).resolves.toBe('Eclipse total')
    expect(fetchImpl.mock.calls[0][0]).toContain(
      encodeURIComponent('https://www.youtube.com/watch?v=So1dSmNAcBQ')
    )
  })

  test('fetchYouTubeTitle returns null if the video is not available', async () => {
    const notFound = jest.fn().mockResolvedValue({ ok: false })
    const offline = jest.fn().mockRejectedValue(new Error('network'))

    await expect(fetchYouTubeTitle('So1dSmNAcBQ', notFound)).resolves.toBeNull()
    await expect(fetchYouTubeTitle('So1dSmNAcBQ', offline)).resolves.toBeNull()
  })
})

describe('external media entry in S3', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    process.env.S3_IMAGES_BUCKET_NAME = 'sac-images'
    process.env.AWS_REGION = 'us-east-1'
  })

  afterEach(() => {
    delete process.env.S3_IMAGES_BUCKET_NAME
    delete process.env.AWS_REGION
  })

  test('rename changes only the index, because there is no file to move', async () => {
    const { renameMediaEntry } = require('@/lib/media-s3')
    routeSend({
      GetObjectCommand: jsonBody({ media: [youtubeEntry], updatedAt: null }),
    })

    const updated = await renameMediaEntry('eclipse-total', 'eclipse-2026')

    expect(updated).toMatchObject({ slug: 'eclipse-2026', videoUrl: youtubeEntry.videoUrl })
    expect(sentCount('CopyObjectCommand')).toBe(0)
    expect(sentCount('DeleteObjectCommand')).toBe(0)
    const indexPut = sentInputs('PutObjectCommand').find((i) => i.Key === 'media/index.json')
    expect(JSON.parse(indexPut.Body).media.map((m) => m.slug)).toEqual(['eclipse-2026'])
  })

  test('delete sends no S3 delete, because the source hosts the video and the poster', async () => {
    const { deleteMediaAssetObjects } = require('@/lib/media-s3')
    routeSend({})

    await deleteMediaAssetObjects(youtubeEntry)

    expect(sentCount('DeleteObjectsCommand')).toBe(0)
  })
})

describe('external video sources', () => {
  test('identifies YouTube and Facebook, and rejects other hosts', () => {
    expect(getExternalVideo('https://youtu.be/So1dSmNAcBQ')).toEqual({
      provider: 'youtube',
      id: 'So1dSmNAcBQ',
      portrait: false,
    })
    expect(getExternalVideo(FACEBOOK_URL)).toMatchObject({ provider: 'facebook' })
    expect(getExternalVideo('https://vimeo.com/123456')).toBeNull()
  })

  test('only YouTube has a poster with no API key', () => {
    expect(externalVideoPoster(getExternalVideo('https://youtu.be/So1dSmNAcBQ'))).toBe(
      youTubePosterUrl('So1dSmNAcBQ')
    )
    expect(externalVideoPoster(getExternalVideo(FACEBOOK_URL))).toBeNull()
    expect(externalVideoPoster(null)).toBeNull()
  })

  test('parseMediaVideoUrl accepts only an http(s) URL on a supported host', () => {
    expect(parseMediaVideoUrl(FACEBOOK_URL)).toMatchObject({ provider: 'facebook' })
    expect(parseMediaVideoUrl('https://fb.watch/abc123/')).toMatchObject({ provider: 'facebook' })
    expect(parseMediaVideoUrl('  https://www.youtube.com/watch?v=So1dSmNAcBQ ')).toMatchObject({
      provider: 'youtube',
    })
    // The provider name is in the path or the query, not in the host.
    expect(parseMediaVideoUrl('https://evil.test/?u=facebook.com/videos/1')).toBeNull()
    expect(parseMediaVideoUrl('https://evil.test/youtube.com/watch?v=So1dSmNAcBQ')).toBeNull()
    expect(parseMediaVideoUrl('javascript:alert("facebook.com")')).toBeNull()
    expect(parseMediaVideoUrl('not a url')).toBeNull()
    expect(parseMediaVideoUrl('')).toBeNull()
  })
})

describe('MediaPlayer with an external entry', () => {
  const MediaPlayer = require('@/components/MediaPlayer').default

  test('renders the YouTube poster and no video element', () => {
    const html = renderToStaticMarkup(
      React.createElement(MediaPlayer, {
        url: '/media/eclipse-total',
        videoUrl: youtubeEntry.videoUrl,
      })
    )

    expect(html).toContain(youTubePosterUrl('So1dSmNAcBQ'))
    expect(html).not.toContain('<video')
  })

  test('renders the Facebook plugin iframe and no video element', () => {
    const html = renderToStaticMarkup(
      React.createElement(MediaPlayer, { url: '/media/charla', videoUrl: FACEBOOK_URL })
    )

    expect(html).toContain('https://www.facebook.com/plugins/video.php?href=')
    expect(html).toContain(encodeURIComponent(FACEBOOK_URL))
    expect(html).not.toContain('<video')
  })

  test('renders the stream video element for an uploaded file', () => {
    const html = renderToStaticMarkup(
      React.createElement(MediaPlayer, { url: '/media/observacion-lunar' })
    )

    expect(html).toContain('/api/media/observacion-lunar/stream')
  })
})
