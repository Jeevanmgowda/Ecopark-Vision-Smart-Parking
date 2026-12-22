import { useEffect, useState } from 'react'
import { BarChart, HBars, LineChart } from '../components/Charts'
import { Waiting } from '../components/Widgets'
import { useAuth } from '../lib/auth'
import { useDaily, useRealtimeRows, type ParkingSession } from '../lib/data'
import { dt, dur, MODEL_NAMES, money, pct, pct1 } from '../lib/format'
import { useHistory } from '../lib/history'
import { useLive } from '../lib/live'
import { supabase } from '../lib/supabase'

function Confusion({ a }: { a?: { tp: number; fp: number; tn: number; fn: number } }) {
  if (!a) return null
  const tot = a.tp + a.fp + a.tn + a.fn
  const cell = (v: number, ok: boolean) => {
    const sh = v / Math.max(1, tot)
    const mix = ok ? `var(--free) ${8 + Math.round(sh * 30)}%` : `var(--occupied) ${v ? 14 : 0}%`
    return <td style={{ background: `color-mix(in srgb, ${mix}, var(--surface-2))` }}><b>{v.toLocaleString()}</b>{pct1(sh)}</td>
  }
  return <table className="cm">
    <caption className="sr-only">Predicted against actual bay states</caption>
    <thead><tr><td /><th scope="col">Predicted free</th><th scope="col">Predicted occupied</th></tr></thead>
    <tbody><tr><th scope="row">Free</th>{cell(a.tn, true)}{cell(a.fp, false)}</tr>
      <tr><th scope="row">Occupied</th>{cell(a.fn, false)}{cell(a.tp, true)}</tr></tbody>
  </table>
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
function Heatmap({ heat }: { heat: { avg: number; count: number }[][] }) {
  const [at, setAt] = useState('')
  if (!heat.some(d => d.some(c => c.count))) return <div className="empty">No occupancy stored for the last 90 days</div>
  return <>
    <div className="table-wrap" tabIndex={0}><table className="heatmap" aria-label="Average occupancy by hour and weekday" onPointerLeave={() => setAt('')}>
      <thead><tr><td />{Array.from({ length: 24 }, (_, h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
      <tbody>{DAYS.map((d, wd) => <tr key={d}><th scope="row">{d}</th>
        {heat[wd].map((c, h) => {
          const text = c.count ? `${d} ${h}:00, ${pct(c.avg)} average occupancy from ${c.count} samples` : `${d} ${h}:00, no data`
          return <td key={h} aria-label={text} onPointerEnter={() => setAt(text)} onPointerDown={() => setAt(text)}
            style={c.count ? { background: `color-mix(in srgb, var(--series-1) ${12 + c.avg * 75}%, var(--surface))` } : undefined} />
        })}</tr>)}</tbody>
    </table></div>
    <p className="muted row wrap" aria-hidden="true">{at || <>Empty <i className="heat-scale" /> Full</>}</p>
  </>
}

export default function Analytics() {
  const { state: S, includeDemo } = useLive()
  const { member } = useAuth()
  const { pts, xFmt } = useHistory()
  const sessions = useRealtimeRows<ParkingSession>('parking_sessions', member?.site.id, 'id', 60, includeDemo)
  const daily = useDaily(member?.site.id, 14, includeDemo)
  const [heat, setHeat] = useState<{ avg: number; count: number }[][]>([])
  const [bayUse, setBayUse] = useState<{ bay: string; sessions: number; avgStay: number }[]>([])
  useEffect(() => {
    const siteId = member?.site.id
    if (!siteId) return
    let stop = false
    const since = new Date(Date.now() - 90 * 86400e3).toISOString()
    const load = async () => {
      let snapshots = supabase.from('occupancy_snapshots').select('recorded_at,occupancy,is_demo')
        .eq('site_id', siteId).gte('recorded_at', since).order('recorded_at', { ascending: false }).limit(10000)
      let sessionsQ = supabase.from('parking_sessions').select('bay,stay_min,is_demo')
        .eq('site_id', siteId).gte('ended_at', since).limit(10000)
      if (!includeDemo) { snapshots = snapshots.eq('is_demo', false); sessionsQ = sessionsQ.eq('is_demo', false) }
      const [sr, pr] = await Promise.all([snapshots, sessionsQ])
      if (stop) return
      if (sr.data) {
        const cells = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => ({ sum: 0, count: 0 })))
        for (const row of sr.data) {
          const at = new Date(row.recorded_at)
          const cell = cells[at.getDay()][at.getHours()]
          cell.sum += Number(row.occupancy) || 0; cell.count++
        }
        setHeat(cells.map(weekday => weekday.map(c => ({ avg: c.count ? c.sum / c.count : 0, count: c.count }))))
      }
      if (pr.data) {
        const byBay = new Map<string, { sessions: number; stay: number }>()
        for (const row of pr.data) {
          const b = byBay.get(row.bay) ?? { sessions: 0, stay: 0 }
          b.sessions++; b.stay += Number(row.stay_min) || 0; byBay.set(row.bay, b)
        }
        setBayUse([...byBay.entries()].map(([bay, b]) => ({ bay, sessions: b.sessions, avgStay: b.stay / b.sessions }))
          .sort((a, b) => b.sessions - a.sessions).slice(0, 10))
      }
    }
    load().catch(() => {})
    return () => { stop = true }
  }, [member?.site.id, includeDemo])
  if (!S?.source || S.status !== 'running') return <Waiting />
  const b = S.business, sym = b.tariff.currency_symbol, fc = S.forecast || {}
  const m = (v: number) => money(sym, v)
  const sess = sessions.length ? sessions.map(s => ({ key: s.id, when: dt(s.ended_at), bay: s.bay, stay: s.stay_min, fee: Number(s.fee) }))
    : b.recent.map((s: any, i: number) => ({ key: i, when: s.day, bay: s.slot, stay: s.stay_min, fee: s.fee }))
  const acc = ['ensemble', 'cnn', 'hog_svm', 'threshold'].filter(k => S.accuracy[k]).map(k => ({
    name: MODEL_NAMES[k], value: S.accuracy[k].accuracy,
    detail: `precision ${pct1(S.accuracy[k].precision)}, recall ${pct1(S.accuracy[k].recall)}`,
  }))
  return (
    <div className="stack">
      <div className="cols">
        <div className="card stack">
          <div className="section-head"><h2>Occupancy and forecast</h2>
            <div className="seg-legend"><span><i className="ln s1" />Actual</span><span><i className="ln s1 dash" />Forecast +30 min</span></div></div>
          <LineChart label="Occupancy" yMin={0} yMax={1} yFmt={pct} xFmt={xFmt} series={[
            { name: 'Actual', color: 'var(--series-1)', points: pts.map(p => [p.x, p.occ, p.label]) },
            { name: 'Forecast +30 min', color: 'var(--series-1)', dash: true, points: pts.filter(p => p.f30 != null).map(p => [p.x + .5, p.f30 as number]) },
          ]} />
          <dl className="facts-row">{['15', '30', '60'].filter(k => fc[k] != null).map(k =>
            <div key={k}><dt>In {k} min</dt><dd>{pct(fc[k])}<small>about {Math.max(0, Math.round((1 - fc[k]) * S.total))} free</small></dd></div>)}</dl>
        </div>
        <div className="card stack">
          <div className="section-head"><h2>Revenue today</h2><span className="muted">{m(b.revenue_today)}, {b.day}</span></div>
          <LineChart label="Revenue" yMin={0} yFmt={m} xFmt={xFmt}
            series={[{ name: 'Revenue', color: 'var(--series-1)', points: pts.filter(p => p.revenue != null).map(p => [p.x, p.revenue as number, p.label]) }]} />
          <dl className="facts-row">
            {[['Peak occupancy', pct(b.peak_occupancy)], ['Sessions', b.sessions_today], ['Avg. stay', b.sessions_today ? dur(b.avg_stay_min) : '–'],
              ['Avg. ticket', b.sessions_today ? m(b.revenue_today / b.sessions_today) : '–']].map(([k, v]) =>
              <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
          </dl>
        </div>
      </div>
      <div className="cols">
        <div className="card stack">
          <div className="section-head"><h2>Daily revenue</h2><span className="muted">last 14 days</span></div>
          <BarChart label="Revenue" fmt={m} empty="No completed sessions stored yet"
            data={daily.map(d => ({ label: new Date(d.day).toLocaleDateString([], { day: 'numeric', month: 'short' }), value: d.revenue,
              sub: `${d.sessions} sessions, avg ${dur(d.avgStay)}` }))} />
        </div>
        <div className="card stack">
          <div className="section-head"><h2>Completed sessions</h2><span className="muted">{sessions.length ? 'live' : ''}</span></div>
          <div className="table-wrap short" tabIndex={0}><table className="tbl">
            <thead><tr><th>Ended</th><th>Bay</th><th className="right">Duration</th><th className="right">Fee</th></tr></thead>
            <tbody>{sess.length ? sess.map((s: any) => <tr key={s.key}><td className="muted">{s.when}</td><td>{s.bay}</td>
              <td className="right">{dur(s.stay)}</td><td className="right">{m(s.fee)}</td></tr>)
              : <tr><td colSpan={4} className="muted">No completed sessions yet</td></tr>}</tbody>
          </table></div>
        </div>
      </div>
      <div className="card stack">
        <div className="section-head"><h2>Detection accuracy</h2><span className="muted">this session</span></div>
        <div className="cols">
          <HBars rows={acc} fmt={pct1} max={1} empty="Not available for this source" />
          <Confusion a={S.accuracy[S.method]} />
        </div>
      </div>
      <div className="cols">
        <div className="card stack">
          <div className="section-head"><h2>Occupancy by hour and weekday</h2><span className="muted">last 90 days, local time</span></div>
          <Heatmap heat={heat} />
        </div>
        <div className="card stack">
          <div className="section-head"><h2>Bay utilization</h2><span className="muted">last 90 days</span></div>
          {bayUse.length ? <ol className="bay-ranking">{bayUse.map((b, i) => <li key={b.bay}><span className="rank">{i + 1}</span><b>{b.bay}</b>
            <span>{b.sessions} stays</span><span>{dur(b.avgStay)} avg.</span></li>)}</ol> : <div className="empty">No completed stays in this period</div>}
        </div>
      </div>
    </div>
  )
}
