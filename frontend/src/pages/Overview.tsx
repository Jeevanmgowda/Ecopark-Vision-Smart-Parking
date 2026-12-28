import { Link } from 'react-router-dom'
import { ArrowRight, Download, ExternalLink } from 'lucide-react'
import { LineChart } from '../components/Charts'
import { Alerts, Bays, Feed, Led, Waiting } from '../components/Widgets'
import { useAuth } from '../lib/auth'
import { useRealtimeRows, type ParkingEvent } from '../lib/data'
import { dur, kg, money, pct } from '../lib/format'
import { useHistory } from '../lib/history'
import { useLive } from '../lib/live'
import { Metric, Metrics } from '../ui/Bits'

const LABEL: Record<string, string> = { arrive: 'Entry', depart: 'Exit', turned_away: 'Turned away', source: 'Camera', alert: 'Alert' }
const TONE: Record<string, string> = { arrive: 'free', depart: 'info', turned_away: 'occupied', alert: 'held' }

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
    <div className="stack">
      <Metrics six>
        <Metric label="Available bays" tone="free" value={<>{st.free} <small>of {st.total}</small></>} note={st.occupancy === 1 ? 'The lot is full' : st.free === 0 ? 'No confirmed free bays' : r < .15 ? 'Running low' : undefined} />
        <Metric label="Occupancy" value={pct(st.occupancy)} note={f30 != null ? `${pct(f30)} expected in 30 min` : undefined} />
        <Metric label="Revenue today" value={money(sym, b.revenue_today)} note={`+${money(sym, b.revenue_accrued)} from parked vehicles`} />
        <Metric label="Vehicles today" value={b.entries_today} note={`${b.sessions_today} exits, ${b.parked_now} parked`} />
        <Metric label="Average stay" value={b.sessions_today ? dur(b.avg_stay_min) : '–'} note={`Turnover ${b.turnover.toFixed(1)}× per bay`} />
        <Metric label="CO₂ avoided" value={<>{kg(e.co2_kg_saved)} <small>kg</small></>} note={e.co2_kg_unguided > 0 ? `Estimated, ${e.reduction_pct.toFixed(0)}% less searching` : 'Estimated'} />
      </Metrics>

      <div className="cols wide-left">
        <div className="card stack">
          <div className="section-head"><h2>Entrance camera</h2><Link to="/live" className="btn btn-plain">Open live view <ArrowRight /></Link></div>
          <Feed />
        </div>
        <div className="stack">
          <div className="card stack">
            <div className="section-head"><h2>Entry sign</h2><a href="/display" target="_blank" className="btn btn-plain">Full screen <ExternalLink /></a></div>
            <Led sign={st.sign} />
          </div>
          <div className="card stack grow">
            <div className="section-head"><h2>Alerts</h2><span className={'badge' + (st.alerts.length ? ' occupied' : '')}>{st.alerts.length}</span></div>
            <Alerts alerts={st.alerts} />
          </div>
        </div>
      </div>

      <div className="cols wide-left">
        <div className="card stack">
          <div className="section-head"><h2>Occupancy</h2>
            <div className="seg-legend"><span><i className="ln s1" />Actual</span><span><i className="ln s1 dash" />Forecast +30 min</span></div></div>
          <LineChart label="Occupancy" yMin={0} yMax={1} yFmt={pct} xFmt={xFmt} series={[
            { name: 'Actual', color: 'var(--series-1)', points: pts.map(p => [p.x, p.occ, p.label]) },
            { name: 'Forecast +30 min', color: 'var(--series-1)', dash: true, points: pts.filter(p => p.f30 != null).map(p => [p.x + .5, p.f30 as number]) },
          ]} />
        </div>
        <div className="card stack">
          <div className="section-head"><h2>Bays</h2><span className="muted">{st.free} free, {st.total - st.free} occupied</span></div>
          <Bays st={st} compact />
        </div>
      </div>

      <div className="card stack">
        <div className="section-head"><h2>Recent activity</h2><Link to="/reports" className="btn btn-ghost"><Download />Export</Link></div>
        <div className="table-wrap short" tabIndex={0}><table className="tbl">
          <thead><tr><th>Time</th><th>Event</th><th>Bay</th><th>Details</th></tr></thead>
          <tbody>{evts.length ? evts.map(x => <tr key={x.id}><td>{x.clock}</td><td><span className={'badge ' + (TONE[x.kind] ?? '')}>{LABEL[x.kind] ?? x.kind}</span></td>
            <td>{x.bay || '–'}</td><td className="muted">{x.detail}</td></tr>)
            : <tr><td colSpan={4} className="muted">No activity yet</td></tr>}</tbody>
        </table></div>
      </div>
    </div>
  )
}
