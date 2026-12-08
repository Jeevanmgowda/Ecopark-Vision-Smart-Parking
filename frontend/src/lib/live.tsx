import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { api, token } from './api'

/* Live engine state pushed over a WebSocket (twice a second). */
export type LiveState = Record<string, any>
export interface CameraInfo { id: string; name: string; active: boolean; status: string }
type Conn = 'connecting' | 'live' | 'offline'

interface LiveCtx {
  state: LiveState | null
  conn: Conn
  cameras: CameraInfo[]
  cameraId: string | null
  setCameraId: (id: string) => void
  refreshCameras: () => Promise<CameraInfo[]>
  includeDemo: boolean
  setIncludeDemo: (v: boolean) => void
}

const Ctx = createContext<LiveCtx>({
  state: null, conn: 'connecting', cameras: [], cameraId: null,
  setCameraId: () => {}, refreshCameras: async () => [], includeDemo: false, setIncludeDemo: () => {},
})
export const useLive = () => useContext(Ctx)

export function LiveProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<LiveState | null>(null)
  const [conn, setConn] = useState<Conn>('connecting')
  const [cameras, setCameras] = useState<CameraInfo[]>([])
  const [cameraId, setCameraId] = useState<string | null>(null)
  const [includeDemo, setIncludeDemo] = useState(false)
  const alive = useRef(true)
  const refreshCameras = useCallback(async () => {
    const list = await api<CameraInfo[]>('/api/cameras')
    setCameras(list)
    setCameraId(current => list.some(c => c.id === current) ? current : list[0]?.id ?? null)
    return list
  }, [])

  useEffect(() => {
    refreshCameras().catch(() => {})
  }, [refreshCameras])

  useEffect(() => {
    alive.current = true
    let ws: WebSocket | null = null
    let retry: number | undefined
    const open = async () => {
      const t = await token()
      if (!alive.current) return
      const proto = location.protocol === 'https:' ? 'wss' : 'ws'
      const q = cameraId ? `?camera_id=${encodeURIComponent(cameraId)}` : ''
      ws = new WebSocket(`${proto}://${location.host}/ws/state${q}`)
      ws.onopen = () => {
        ws?.send(JSON.stringify({ token: t, ...(cameraId ? { camera_id: cameraId } : {}) }))
      }
      ws.onmessage = e => {
        try {
          setState(JSON.parse(e.data))
          setConn('live')
        } catch { /* ignore */ }
      }
      ws.onclose = () => {
        setConn('offline')
        if (alive.current) retry = window.setTimeout(open, 2000)
      }
    }
    open()
    return () => {
      alive.current = false
      clearTimeout(retry)
      ws?.close()
    }
  }, [cameraId])

  return (
    <Ctx.Provider value={{ state, conn, cameras, cameraId, setCameraId, refreshCameras, includeDemo, setIncludeDemo }}>
      {children}
    </Ctx.Provider>
  )
}
