import { useEffect, useState } from 'react'
import { getSession } from '../services/auth.js'
import { USE_MOCK } from '../services/config.js'

export default function ActivityImage({ image, ...props }) {
  const [loadedImage, setLoadedImage] = useState({ url: null, src: null })
  const src = USE_MOCK ? image.url : loadedImage.url === image.url ? loadedImage.src : null

  useEffect(() => {
    if (USE_MOCK) return undefined

    const controller = new AbortController()
    let objectUrl

    const token = getSession()?.accessToken
    fetch(image.url, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: controller.signal,
    })
      .then((response) => {
        if (!response.ok) throw new Error('Không tải được ảnh hoạt động.')
        return response.blob()
      })
      .then((blob) => {
        objectUrl = URL.createObjectURL(blob)
        if (controller.signal.aborted) {
          URL.revokeObjectURL(objectUrl)
          return
        }
        setLoadedImage({ url: image.url, src: objectUrl })
      })
      .catch(() => {})

    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [image.url])

  return src ? <img {...props} src={src} /> : null
}
