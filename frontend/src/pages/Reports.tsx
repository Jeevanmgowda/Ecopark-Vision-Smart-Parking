import { useEffect, useState } from 'react'
import Icon from '../components/Icon'
import { Msg } from '../components/Widgets'
import { useAuth } from '../lib/auth'
import { fetchAll } from '../lib/data'
import { download, toCSV } from '../lib/format'
import { supabase } from '../lib/supabase'

const TABLES = [
  { table: 'parking_sessions', name: 'Parking sessions', desc: 'Bay, duration and fee for every completed stay', col: 'ended_at' },
  { table: 'parking_events', name: 'Entry / exit events', desc: 'Arrivals, departures, turned-away vehicles', col: 'recorded_at' },
  { table: 'occupancy_snapshots', name: 'Occupancy log', desc: 'Free bays, occupancy, forecast, accuracy over time', col: 'recorded_at' },
  { table: 'emission_savings', name: 'Emissions savings', desc: 'Search time, fuel and CO₂ avoided per vehicle', col: 'recorded_at' },
]
const day = (d: Date) => d.toISOString().slice(0, 10)

export default function Reports() {
  const { member } = useAuth()
  const [from, setFrom] = useState(day(new Date(Date.now() - 7 * 86400e3)))
  const [to, setTo] = useState(day(new Date()))
  const [counts, setCounts] = useState<Record<string, number | null>>({})
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const site = member!.site.id
  const range = [new Date(from + 'T00:00:00').toISOString(), new Date(to + 'T23:59:59').toISOString()]

  useEffect(() => {
    let stop = false
    Promise.all(TABLES.map(t => supabase.from(t.table).select('id', { count: 'exact', head: true }).eq('site_id', site)
      .gte(t.col, range[0]).lte(t.col, range[1]).then(r => [t.table, r.count] as const)))
      .then(r => { if (!stop) setCounts(Object.fromEntries(r)) })
    return () => { stop = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, to, site])

  const exportCsv = async (t: typeof TABLES[number]) => {
    setBusy(t.table); setMsg(null)
    try {
      const rows = await fetchAll(t.table, site, range[0], range[1], t.col)
      rows.forEach(r => delete r.site_id)
      if (!rows.length) setMsg({ ok: false, text: 'No rows in this date range.' })
      else { download(`${member!.site.code}_${t.table}_${from}_${to}.csv`, toCSV(rows)); setMsg({ ok: true, text: `${rows.length.toLocaleString()} rows exported.` }) }
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }) }
    setBusy('')
  }

  return (
    <section className="page">
      <div className="card">
        <div className="card-head"><h2>Date range</h2></div>
        <div className="row range">
          <label className="field">From<input type="date" value={from} max={to} onChange={e => setFrom(e.target.value)} /></label>
          <label className="field">To<input type="date" value={to} min={from} onChange={e => setTo(e.target.value)} /></label>
          {[['Today', 0], ['7 days', 7], ['30 days', 30]].map(([l, n]) =>
            <button key={l} className="btn btn-ghost btn-sm" onClick={() => { setFrom(day(new Date(Date.now() - +n * 86400e3))); setTo(day(new Date())) }}>{l}</button>)}
        </div>
      </div>
      <div className="grid g-2">
        {TABLES.map(t => (
          <div className="card report" key={t.table}>
            <div className="rep-icon"><Icon name="db" size={20} /></div>
            <div className="rep-body"><b>{t.name}</b><span className="muted">{t.desc}</span>
              <span className="rep-count">{counts[t.table] == null ? '—' : counts[t.table]!.toLocaleString()} rows</span></div>
            <button className="btn btn-ghost" disabled={busy === t.table || !counts[t.table]} onClick={() => exportCsv(t)}>
              <Icon name="dl" />{busy === t.table ? 'Exporting…' : 'CSV'}</button>
          </div>
        ))}
      </div>
      <Msg m={msg} />
    </section>
  )
}
