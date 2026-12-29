'use client'

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'

import type { GlassViewHandle, GlassViewSpec } from './runtime'
import './forced-colors.css'

const forcedColors = window.matchMedia('(forced-colors: active)')
const systemColors = () => forcedColors.matches
function subscribeColors(update: () => void) {
  forcedColors.addEventListener('change', update)
  return () => forcedColors.removeEventListener('change', update)
}

/**
 * Registers a canvas with the shared glass renderer. The spec is read fresh every
 * frame, so callers keep animation state in refs and simply return a new spec.
 *
 * `fallback`: use the CSS track if WebGL2 is unavailable or the system palette
 * must be respected. Forced colors cannot recolor pixels drawn on a canvas.
 */
export function useGlassCanvas(spec: GlassViewSpec) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const specRef = useRef(spec)
  specRef.current = spec
  const handle = useRef<GlassViewHandle | null>(null)
  const [failed, setFailed] = useState(false)
  const forced = useSyncExternalStore(subscribeColors, systemColors)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || forced) return
    setFailed(false)
    let disposed = false
    // The renderer loads lazily: it is the control's own chunk, fetched when one is on the page.
    import('./runtime')
      .then(({ getGlassRuntime }) => getGlassRuntime(specRef.current))
      .then((runtime) => runtime.createView(canvas, () => specRef.current, (gone) => !disposed && setFailed(gone)))
      .then((view) => {
        if (disposed) view.dispose()
        else handle.current = view
      })
      .catch((error) => {
        console.warn('Liquid glass renderer unavailable', error)
        if (!disposed) setFailed(true)
      })
    return () => {
      disposed = true
      handle.current?.dispose()
      handle.current = null
    }
  }, [forced])

  // Any React render (new props, theme, size) repaints once.
  useEffect(() => {
    handle.current?.invalidate()
  })

  const invalidate = useCallback(() => handle.current?.invalidate(), [])
  return { canvasRef, invalidate, fallback: forced || failed }
}
