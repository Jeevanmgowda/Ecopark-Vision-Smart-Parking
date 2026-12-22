import { useEffect, useState } from 'react'
import { Download } from 'lucide-react'
import { Msg } from '../components/Widgets'
import { useAuth } from '../lib/auth'
import { fetchAll } from '../lib/data'
import { download, toCSV } from '../lib/format'
import { useLive } from '../lib/live'
import { supabase } from '../lib/supabase'
import { Button } from '../ui/Button'

const TABLES = [
  { table: 'parking_sessions', name: 'Parking sessions', desc: 'Bay, duration and fee for every completed stay', col: 'ended_at' },
  { table: 'parking_events', name: 'Entry / exit events', desc: 'Arrivals, departures, turned-away vehicles', col: 'recorded_at' },
  { table: 'occupancy_snapshots', name: 'Occupancy log', desc: 'Free bays, occupancy, forecast, accuracy over time', col: 'recorded_at' },
  { table: 'emission_savings', name: 'Emissions savings', desc: 'Search time, fuel and CO₂ avoided per vehicle', col: 'recorded_at' },
]
const day = (d: Date) => d.toISOString().slice(0, 10)

export default function Reports() {
  const { member } = useAuth()
  const { includeDemo } = useLive()
  const [from, setFrom] = useState(day(new Date(Date.now() - 7 * 86400e3)))
  const [to, setTo] = useState(day(new Date()))
  const [counts, setCounts] = useState<Record<string, number | null>>({})
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const site = member!.site.id
  const range = [new Date(from + 'T00:00:00').toISOString(), new Date(to + 'T23:59:59').toISOString()]

  useEffect(() => {
    let stop = false
    Promise.all(TABLES.map(t => {
      let q = supabase.from(t.table).select('id', { count: 'exact', head: true }).eq('site_id', site)
      if (!includeDemo) q = q.eq('is_demo', false)
      return q.gte(t.col, range[0]).lte(t.col, range[1]).then(r => [t.table, r.count] as const)
    }))
      .then(r => { if (!stop) setCounts(Object.fromEntries(r)) })
    return () => { stop = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, to, site, includeDemo])

  const exportCsv = async (t: typeof TABLES[number]) => {
    setBusy(t.table); setMsg(null)
    try {
      const rows = await fetchAll(t.table, site, range[0], range[1], t.col, includeDemo)
      rows.forEach(r => delete r.site_id)
      if (!rows.length) setMsg({ ok: false, text: 'No rows in this date range.' })
      else { download(`${member!.site.code}_${t.table}_${from}_${to}.csv`, toCSV(rows)); setMsg({ ok: true, text: `${rows.length.toLocaleString()} rows exported.` }) }
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }) }
    setBusy('')
  }

  const exportImpactPdf = async () => {
    const win = window.open('', '_blank')
    if (!win) { setMsg({ ok: false, text: 'Allow pop-ups to prepare the PDF report.' }); return }
    setBusy('pdf'); setMsg(null)
    try {
      const [sessions, savings, events] = await Promise.all([
        fetchAll('parking_sessions', site, range[0], range[1], 'ended_at', includeDemo),
        fetchAll('emission_savings', site, range[0], range[1], 'recorded_at', includeDemo),
        fetchAll('parking_events', site, range[0], range[1], 'recorded_at', includeDemo),
      ])
      const total = (rows: Record<string, unknown>[], key: string) => rows.reduce((sum, row) => sum + (Number(row[key]) || 0), 0)
      const revenue = total(sessions, 'fee')
      const co2 = total(savings, 'co2_saved_kg')
      const fuel = total(savings, 'fuel_saved_l')
      const arrivals = events.filter(e => e.kind === 'arrive').length
      const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
      const revenueByDay = new Map<string, number>()
      for (const row of sessions) {
        const d = String(row.ended_at ?? '').slice(0, 10)
        if (d) revenueByDay.set(d, (revenueByDay.get(d) ?? 0) + (Number(row.fee) || 0))
      }
      const chartDays = [...revenueByDay.entries()].sort(([a], [b]) => a.localeCompare(b)).slice(-31)
      const chartMax = Math.max(1, ...chartDays.map(([, v]) => v))
      const chartWidth = Math.max(90, 48 + chartDays.length * 20)
      const bars = chartDays.map(([d, value], i) => {
        const x = 34 + i * 20, height = 100 * value / chartMax
        return `<rect x="${x}" y="${118 - height}" width="13" height="${height}" rx="2" fill="#0f766e"><title>${esc(d)}: ${value.toFixed(2)}</title></rect>`
      }).join('')
      const title = `${member!.site.name} — Sustainability impact report`
      win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
        body{font:14px system-ui,sans-serif;color:#172338;max-width:820px;margin:40px auto;padding:0 24px}h1{font-size:26px;margin-bottom:4px}h2{font-size:16px;margin-top:30px}
        .sub{color:#64748b}.grid{display:grid;grid-template-columns:repeat(2,1fr);gap:12px;margin:24px 0}.k{border:1px solid #dce3ec;border-radius:9px;padding:16px}.k b{display:block;font-size:24px;margin-top:5px}
        .note{background:#f3f7fc;padding:14px;border-radius:8px;line-height:1.6}footer{margin-top:36px;color:#64748b;font-size:11px}@media print{body{margin:0;max-width:none}}
      </style></head><body><h1>${esc(title)}</h1><div class="sub">${esc(from)} through ${esc(to)} · ${includeDemo ? 'including demo data' : 'live data only'}</div>
      <div class="grid"><div class="k">Parking sessions<b>${sessions.length.toLocaleString()}</b></div><div class="k">Recorded arrivals<b>${arrivals.toLocaleString()}</b></div>
      <div class="k">Parking revenue<b>${revenue.toFixed(2)} ${esc(member!.site.tariff.currency_symbol || '')}</b></div><div class="k">Fuel avoided<b>${fuel.toFixed(2)} L</b></div>
      <div class="k">CO₂ avoided<b>${co2.toFixed(2)} kg</b></div><div class="k">Emission records<b>${savings.length.toLocaleString()}</b></div></div>
      <h2>Revenue by day</h2><svg role="img" aria-label="Revenue by day, latest ${chartDays.length} days" viewBox="0 0 ${chartWidth} 132" width="100%" height="150"><path d="M28 8V118H${chartWidth}" fill="none" stroke="#94a3b8"/>${bars}</svg>
      <h2>SDG 11 · Sustainable cities and communities</h2><p class="note">Occupancy guidance directed arriving drivers toward available bays. This report records ${arrivals.toLocaleString()} arrivals and ${sessions.length.toLocaleString()} completed stays in the selected period.</p>
      <h2>SDG 13 · Climate action</h2><p class="note">The project estimates ${fuel.toFixed(2)} litres of fuel and ${co2.toFixed(2)} kg of CO₂ avoided by reducing time spent searching for parking. These are model-based estimates from the system's saved emission records.</p>
      <footer>Generated by EcoPark Vision · Values reflect records available to this account at export time.</footer>
      <script>window.onload=()=>window.print()</script></body></html>`)
      win.document.close()
      setMsg({ ok: true, text: 'Print dialog opened. Choose “Save as PDF” to export.' })
    } catch (e) { win.close(); setMsg({ ok: false, text: (e as Error).message }) }
    setBusy('')
  }

  return (
    <div className="stack">
      <section className="card stack">
        <div className="section-head"><h2>Date range</h2></div>
        <div className="dates">
          <label className="field">From<input className="input" type="date" value={from} max={to} onChange={e => e.target.value && setFrom(e.target.value)} /></label>
          <label className="field">To<input className="input" type="date" value={to} min={from} onChange={e => e.target.value && setTo(e.target.value)} /></label>
          {([['Today', 0], ['7 days', 7], ['30 days', 30]] as const).map(([l, n]) =>
            <button key={l} className="btn btn-ghost" onClick={() => { setFrom(day(new Date(Date.now() - n * 86400e3))); setTo(day(new Date())) }}>{l}</button>)}
          <Button className="btn-wide" busy={busy === 'pdf'} onClick={exportImpactPdf}>{busy === 'pdf' ? 'Preparing…' : 'Impact PDF'}</Button>
        </div>
        <Msg m={msg} />
      </section>
      <section className="card">
        <h2>Export stored records</h2>
        <ul className="team">
          {TABLES.map(t => (
            <li key={t.table}>
              <div className="who"><b>{t.name}</b><small>{t.desc}</small></div>
              <span className="muted">{counts[t.table] == null ? '–' : counts[t.table]!.toLocaleString()} rows</span>
              <Button variant="ghost" aria-label={`Download ${t.name.toLowerCase()} as CSV`} busy={busy === t.table} disabled={!counts[t.table]} onClick={() => exportCsv(t)}>
                <Download />{busy === t.table ? 'Exporting…' : 'CSV'}</Button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
