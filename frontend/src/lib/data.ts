import { useEffect, useState } from 'react'
import { supabase } from './supabase'

export interface Snapshot {
  id: number; recorded_at: string; source: string; clock: string; x_hours: number | null; method: string
  free: number; total: number; occupancy: number; accuracy: number | null; forecast30: number | null
  co2_saved_kg: number; co2_unguided_kg: number | null; co2_guided_kg: number | null; fuel_saved_l: number
  revenue: number | null; entries: number | null; is_demo?: boolean
}
export interface ParkingEvent { id: number; recorded_at: string; source: string; clock: string; kind: string; bay: string | null; detail: string | null; is_demo?: boolean }
export interface ParkingSession { id: number; ended_at: string; source: string; day_key: string; bay: string; stay_min: number; fee: number; is_demo?: boolean }
export interface ModelRun { id: number; created_at: string; report: any }

/** Recent occupancy snapshots for one camera source, refreshed every few seconds. */
export function useSnapshots(siteId: string | undefined, source: string | undefined, limit = 720, every = 5000, includeDemo = false) {
  const [rows, setRows] = useState<Snapshot[]>([])
  useEffect(() => {
    if (!siteId || !source) return
    let stop = false
    const load = async () => {
      let q = supabase.from('occupancy_snapshots').select('*')
        .eq('site_id', siteId).eq('source', source)
      if (!includeDemo) q = q.eq('is_demo', false)
      const { data } = await q.order('id', { ascending: false }).limit(limit)
      if (!stop && data) setRows((data as Snapshot[]).reverse())
    }
    load()
    const t = setInterval(load, every)
    return () => { stop = true; clearInterval(t) }
  }, [siteId, source, limit, every, includeDemo])
  return rows
}

/** Rows of a realtime-enabled table: initial load + inserts pushed by Supabase Realtime. */
export function useRealtimeRows<T extends { id: number; is_demo?: boolean }>(
  table: 'parking_events' | 'parking_sessions',
  siteId: string | undefined,
  orderCol: string,
  limit = 50,
  includeDemo = false,
) {
  const [rows, setRows] = useState<T[]>([])
  useEffect(() => {
    if (!siteId) return
    let stop = false
    let q = supabase.from(table).select('*').eq('site_id', siteId)
    if (!includeDemo) q = q.eq('is_demo', false)
    q.order(orderCol, { ascending: false }).limit(limit)
      .then(({ data }) => { if (!stop && data) setRows(data as T[]) })
    const ch = supabase.channel(`${table}-${siteId}-${includeDemo ? 'all' : 'live'}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table, filter: `site_id=eq.${siteId}` },
        p => {
          const row = p.new as T
          if (!includeDemo && row.is_demo) return
          setRows(r => [row, ...r].slice(0, limit))
        })
      .subscribe()
    return () => { stop = true; supabase.removeChannel(ch) }
  }, [table, siteId, orderCol, limit, includeDemo])
  return rows
}

/** Daily revenue / session totals over the last N days (prefers daily_stats, falls back to parking_sessions). */
export function useDaily(siteId: string | undefined, days = 14, includeDemo = false) {
  const [rows, setRows] = useState<{ day: string; revenue: number; sessions: number; avgStay: number }[]>([])
  useEffect(() => {
    if (!siteId) return
    const sinceDay = new Date(Date.now() - days * 86400e3).toISOString().slice(0, 10)
    const sinceIso = new Date(Date.now() - days * 86400e3).toISOString()
    const load = async () => {
      let dq = supabase.from('daily_stats').select('day, revenue, sessions').eq('site_id', siteId).gte('day', sinceDay)
      if (!includeDemo) dq = dq.eq('is_demo', false)
      const { data: dData } = await dq.order('day')
      if (dData && dData.length > 0) {
        const by = new Map<string, { revenue: number; sessions: number }>()
        for (const r of dData as { day: string; revenue: number; sessions: number }[]) {
          const b = by.get(r.day) || { revenue: 0, sessions: 0 }
          b.revenue += Number(r.revenue); b.sessions += Number(r.sessions)
          by.set(r.day, b)
        }
        setRows([...by.entries()].map(([day, b]) => ({ day, revenue: b.revenue, sessions: b.sessions, avgStay: 0 })))
        return
      }
      let sq = supabase.from('parking_sessions').select('ended_at, fee, stay_min')
        .eq('site_id', siteId).gte('ended_at', sinceIso)
      if (!includeDemo) sq = sq.eq('is_demo', false)
      const { data } = await sq.order('ended_at').limit(20000)
      const by = new Map<string, { revenue: number; sessions: number; stay: number }>()
      for (const r of (data || []) as { ended_at: string; fee: number; stay_min: number }[]) {
        const d = r.ended_at.slice(0, 10)
        const b = by.get(d) || { revenue: 0, sessions: 0, stay: 0 }
        b.revenue += Number(r.fee); b.sessions += 1; b.stay += r.stay_min
        by.set(d, b)
      }
      setRows([...by.entries()].map(([day, b]) => ({ day, revenue: b.revenue, sessions: b.sessions, avgStay: b.stay / b.sessions })))
    }
    load()
    const t = setInterval(load, 30000)
    return () => clearInterval(t)
  }, [siteId, days, includeDemo])
  return rows
}

export async function fetchAll(table: string, siteId: string, from: string, to: string, timeCol: string, includeDemo = false) {
  const out: Record<string, unknown>[] = []
  for (let off = 0; ; off += 1000) {
    let q = supabase.from(table).select('*').eq('site_id', siteId)
    if (!includeDemo) q = q.eq('is_demo', false)
    const { data, error } = await q.gte(timeCol, from).lte(timeCol, to).order('id').range(off, off + 999)
    if (error) throw error
    out.push(...(data || []))
    if (!data || data.length < 1000 || out.length >= 100000) break
  }
  return out
}
