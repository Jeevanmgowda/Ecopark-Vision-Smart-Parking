import { useEffect, useState } from 'react'
import { api } from './api'
import { useAuth } from './auth'
import { useSnapshots } from './data'
import { hhmm } from './format'
import { useLive } from './live'

export interface HPoint {
  x: number; label: string; occ: number; f30: number | null; co2u: number; co2g: number; revenue: number | null; acc: number | null
}

/** Occupancy history for the active camera: stored in Supabase, falls back to the engine's in-memory buffer. */
export function useHistory() {
  const { member } = useAuth()
  const { state, includeDemo } = useLive()
  const src = state?.source?.key as string | undefined
  const snaps = useSnapshots(member?.site.id, src, 720, 5000, includeDemo)
  const [local, setLocal] = useState<HPoint[]>([])
  const useLocal = !snaps.length
  useEffect(() => {
    if (!useLocal || !src) return
    let stop = false
    const load = () => api<any[]>('/api/history').then(h => {
      if (!stop) setLocal(h.map(r => ({ x: r.x, label: r.label, occ: r.occ, f30: r.f30, co2u: r.co2_unguided,
        co2g: r.co2_guided, revenue: r.revenue, acc: r.acc })))
    }).catch(() => {})
    load()
    const t = setInterval(load, 4000)
    return () => { stop = true; clearInterval(t) }
  }, [useLocal, src])
  const pts: HPoint[] = useLocal ? local : snaps.filter(s => s.x_hours != null).map(s => ({
    x: s.x_hours as number, label: s.clock, occ: s.occupancy, f30: s.forecast30, co2u: s.co2_unguided_kg ?? 0,
    co2g: s.co2_guided_kg ?? 0, revenue: s.revenue, acc: s.accuracy,
  }))
  const xFmt = (x: number) => state?.source?.kind === 'sim' ? hhmm(x)
    : new Date(x * 3600e3).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return { pts, xFmt, stored: !useLocal }
}
