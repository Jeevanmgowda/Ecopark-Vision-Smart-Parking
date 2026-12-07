import { Link } from 'react-router-dom'
import { LineChart } from '../components/Charts'
import Icon from '../components/Icon'
import { Alerts, Bays, Feed, Led, Waiting } from '../components/Widgets'
import { useAuth } from '../lib/auth'
import { useRealtimeRows, type ParkingEvent } from '../lib/data'
import { dur, kg, money, pct } from '../lib/format'
import { useHistory } from '../lib/history'
import { useLive } from '../lib/live'

const LABEL: Record<string, string> = { arrive: 'Entry', depart: 'Exit', turned_away: 'Turned away', source: 'Camera', alert: 'Alert' }

export default function Overview() {
  const { state: st } = useLive()
  const { member } = useAuth()
  const events = useRealtimeRows<ParkingEvent>('parking_events', member?.site.id, 'id', 40)
  const { pts, xFmt } = useHistory()
  if (!st?.source || st.status !== 'running') return <Waiting />
  const b = st.business, e = st.emissions, sym = b.tariff.currency_symbol
  const r = st.total ? st.free / st.total : 0
  const f30 = st.forecast?.['30']
  // database feed when available, otherwise the engine's in-memory log
  const evts = events.length ? events.filter(x => x.kind !== 'source').slice(0, 15)
    : [...st.events].reverse().slice(0, 15).map((x: any, i: number) => ({ id: i, clock: x.clock, kind: x.kind, bay: x.slot, detail: x.detail }))
  return (
    <section className="page">
      <div className="kpis">
        <div className="card kpi">
          <span className="k-label">Available bays</span>
          <span className="k-value">{st.free}<small>/ {st.total}</small></span>
          <div className="meter"><div className={st.free === 0 ? 'none' : r < .15 ? 'low' : ''} style={{ width: `${r * 100}%` }} /></div>
        </div>
        <div className="card kpi"><span className="k-label">Occupancy</span><span className="k-value">{pct(st.occupancy)}</span>
          <span className="k-sub">{f30 != null ? `${pct(f30)} expected in 30 min` : ''}</span></div>
        <div className="card kpi"><span className="k-label">Revenue today</span><span className="k-value">{money(sym, b.revenue_today)}</span>
          <span className="k-sub">+{money(sym, b.revenue_accrued)} from parked vehicles</span></div>
        <div className="card kpi"><span className="k-label">Vehicles today</span><span className="k-value">{b.entries_today}</span>
          <span className="k-sub">{b.sessions_today} exits · {b.parked_now} parked</span></div>
        <div className="card kpi"><span className="k-label">Avg. stay</span><span className="k-value">{b.sessions_today ? dur(b.avg_stay_min) : '—'}</span>
          <span className="k-sub">Turnover {b.turnover.toFixed(1)}× per bay</span></div>
        <div className="card kpi"><span className="k-label">CO₂ avoided</span><span className="k-value">{kg(e.co2_kg_saved)} kg</span>
          <span className="k-sub">{e.co2_kg_unguided > 0 ? <><span className="up">−{e.reduction_pct.toFixed(0)}%</span> search emissions</> : '—'}</span></div>
      </div>

      <div className="grid g-2-1">
        <div className="card">
          <div className="card-head"><h2>Entrance camera</h2><Link to="/live" className="link">Open live view <Icon name="ext" size={13} /></Link></div>
          <Feed />
        </div>
        <div className="col">
          <div className="card">
            <div className="card-head"><h2>Entry sign</h2><a href="/display" target="_blank" className="link">Full screen <Icon name="ext" size={13} /></a></div>
            <Led sign={st.sign} />
          </div>
          <div className="card grow">
            <div className="card-head"><h2>Alerts</h2><span className={'badge' + (st.alerts.length ? ' on' : '')}>{st.alerts.length}</span></div>
            <Alerts alerts={st.alerts} />
          </div>
        </div>
      </div>

      <div className="grid g-2-1">
        <div className="card">
          <div className="card-head"><h2>Occupancy</h2>
            <div className="seg-legend"><span><i className="ln s1" />Actual</span><span><i className="ln s1 dash" />Forecast +30 min</span></div></div>
          <LineChart label="Occupancy" yMin={0} yMax={1} yFmt={pct} xFmt={xFmt} series={[
            { name: 'Actual', color: 'var(--series-1)', points: pts.map(p => [p.x, p.occ, p.label]) },
            { name: 'Forecast +30 min', color: 'var(--series-1)', dash: true, points: pts.filter(p => p.f30 != null).map(p => [p.x + .5, p.f30 as number]) },
          ]} />
        </div>
        <div className="card">
          <div className="card-head"><h2>Bays</h2><span className="muted">{st.free} free · {st.total - st.free} occupied</span></div>
          <Bays st={st} compact />
        </div>
      </div>

      <div className="card">
        <div className="card-head"><h2>Recent activity</h2><Link to="/reports" className="btn btn-sm btn-ghost"><Icon name="dl" />Export</Link></div>
        <div className="table-wrap short"><table className="tbl">
          <thead><tr><th>Time</th><th>Event</th><th>Bay</th><th>Details</th></tr></thead>
          <tbody>{evts.length ? evts.map(x => <tr key={x.id}><td>{x.clock}</td><td><span className={'ev ' + x.kind}>{LABEL[x.kind] ?? x.kind}</span></td>
            <td>{x.bay || '—'}</td><td className="muted">{x.detail}</td></tr>)
            : <tr><td colSpan={4} className="muted">No activity yet</td></tr>}</tbody>
        </table></div>
      </div>
    </section>
  )
}
