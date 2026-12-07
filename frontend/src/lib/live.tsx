import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { token } from './api'

/* Live engine state pushed over a WebSocket (twice a second). */
export type LiveState = Record<string, any>
type Conn = 'connecting' | 'live' | 'offline'

const Ctx = createContext<{ state: LiveState | null; conn: Conn }>({ state: null, conn: 'connecting' })
export const useLive = () => useContext(Ctx)

export function LiveProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<LiveState | null>(null)
  const [conn, setConn] = useState<Conn>('connecting')
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    let ws: WebSocket | null = null
    let retry: number | undefined
    const open = async () => {
      const t = await token()
      if (!alive.current) return
      const proto = location.protocol === 'https:' ? 'wss' : 'ws'
      ws = new WebSocket(`${proto}://${location.host}/ws/state`)
      ws.onopen = () => {
        ws?.send(JSON.stringify({ token: t }))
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
  }, [])

  return <Ctx.Provider value={{ state, conn }}>{children}</Ctx.Provider>
}
