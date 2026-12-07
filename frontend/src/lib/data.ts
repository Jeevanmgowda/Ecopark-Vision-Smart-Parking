import { useEffect, useState } from 'react'
import { supabase } from './supabase'

export interface Snapshot {
  id: number; recorded_at: string; source: string; clock: string; x_hours: number | null; method: string
  free: number; total: number; occupancy: number; accuracy: number | null; forecast30: number | null
  co2_saved_kg: number; co2_unguided_kg: number | null; co2_guided_kg: number | null; fuel_saved_l: number
  revenue: number | null; entries: number | null
}
export interface ParkingEvent { id: number; recorded_at: string; source: string; clock: string; kind: string; bay: string | null; detail: string | null }
export interface ParkingSession { id: number; ended_at: string; source: string; day_key: string; bay: string; stay_min: number; fee: number }
export interface ModelRun { id: number; created_at: string; report: any }

/** Recent occupancy snapshots for one camera source, refreshed every few seconds. */
export function useSnapshots(siteId: string | undefined, source: string | undefined, limit = 720, every = 5000) {
  const [rows, setRows] = useState<Snapshot[]>([])
  useEffect(() => {
    if (!siteId || !source) return
    let stop = false
    const load = async () => {
      const { data } = await supabase.from('occupancy_snapshots').select('*')
        .eq('site_id', siteId).eq('source', source).order('id', { ascending: false }).limit(limit)
      if (!stop && data) setRows((data as Snapshot[]).reverse())
    }
    load()
    const t = setInterval(load, every)
    return () => { stop = true; clearInterval(t) }
  }, [siteId, source, limit, every])
  return rows
}

/** Rows of a realtime-enabled table: initial load + inserts pushed by Supabase Realtime. */
export function useRealtimeRows<T extends { id: number }>(table: 'parking_events' | 'parking_sessions', siteId: string | undefined,
  orderCol: string, limit = 50) {
  const [rows, setRows] = useState<T[]>([])
  useEffect(() => {
    if (!siteId) return
    let stop = false
    supabase.from(table).select('*').eq('site_id', siteId).order(orderCol, { ascending: false }).limit(limit)
      .then(({ data }) => { if (!stop && data) setRows(data as T[]) })
    const ch = supabase.channel(`${table}-${siteId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table, filter: `site_id=eq.${siteId}` },
        p => setRows(r => [p.new as T, ...r].slice(0, limit)))
      .subscribe()
    return () => { stop = true; supabase.removeChannel(ch) }
  }, [table, siteId, orderCol, limit])
  return rows
}

/** Daily revenue / session totals over the last N days (from parking_sessions). */
export function useDaily(siteId: string | undefined, days = 14) {
  const [rows, setRows] = useState<{ day: string; revenue: number; sessions: number; avgStay: number }[]>([])
  useEffect(() => {
    if (!siteId) return
    const since = new Date(Date.now() - days * 86400e3).toISOString()
    const load = () => supabase.from('parking_sessions').select('ended_at, fee, stay_min')
      .eq('site_id', siteId).gte('ended_at', since).order('ended_at').limit(20000)
      .then(({ data }) => {
        const by = new Map<string, { revenue: number; sessions: number; stay: number }>()
        for (const r of (data || []) as { ended_at: string; fee: number; stay_min: number }[]) {
          const d = r.ended_at.slice(0, 10)
          const b = by.get(d) || { revenue: 0, sessions: 0, stay: 0 }
          b.revenue += Number(r.fee); b.sessions += 1; b.stay += r.stay_min
          by.set(d, b)
        }
        setRows([...by.entries()].map(([day, b]) => ({ day, revenue: b.revenue, sessions: b.sessions, avgStay: b.stay / b.sessions })))
      })
    load()
    const t = setInterval(load, 30000)
    return () => clearInterval(t)
  }, [siteId, days])
  return rows
}

export async function fetchAll(table: string, siteId: string, from: string, to: string, timeCol: string) {
  const out: Record<string, unknown>[] = []
  for (let off = 0; ; off += 1000) {
    const { data, error } = await supabase.from(table).select('*').eq('site_id', siteId)
      .gte(timeCol, from).lte(timeCol, to).order('id').range(off, off + 999)
    if (error) throw error
    out.push(...(data || []))
    if (!data || data.length < 1000 || out.length >= 100000) break
  }
  return out
}
