import { LineChart } from '../components/Charts'
import { Waiting } from '../components/Widgets'
import { kg } from '../lib/format'
import { useHistory } from '../lib/history'
import { useLive } from '../lib/live'
import { Metric, Metrics } from '../ui/Bits'

const BASIS = [
  ['Unguided search', 't₀ / (1 − occupancy), t₀ 45 s, max 15 min'],
  ['Guided drive', '3 m/s, entrance → bay'],
  ['Crawl fuel use', '1.5 L/h'],
  ['CO₂ factor', '2.31 kg/L petrol, 2.68 kg/L diesel'],
  ['Fleet mix', '70% petrol, 30% diesel'],
  ['Misguidance', '+60 s re-search'],
]

export default function Sustainability() {
  const { state: st } = useLive()
  const { pts, xFmt } = useHistory()
  if (!st?.source || st.status !== 'running') return <Waiting />
  const e = st.emissions
  return (
    <div className="stack">
      <Metrics>
        <Metric label="CO₂ avoided" value={<>{kg(e.co2_kg_saved)} <small>kg</small></>} note={`${e.reduction_pct.toFixed(0)}% lower than unguided searching`} />
        <Metric label="Idling avoided" value={<>{Math.max(0, e.search_min_unguided - e.search_min_guided).toFixed(0)} <small>min</small></>} note={`${e.cars} vehicles guided, ${e.turned_away_saved} kept out when full`} />
        <Metric label="Fuel saved" value={<>{e.fuel_l_saved.toFixed(2)} <small>L</small></>} note={`${e.currency} ${Math.round(e.money_saved).toLocaleString()} for drivers`} />
      </Metrics>
      <p className="muted">These are estimates from the model on this page. Emissions are not measured.</p>
      <div className="cols wide-left top">
        <div className="card stack">
          <div className="section-head"><h2>CO₂ from bay searching</h2>
            <div className="seg-legend"><span><i className="ln s2" />Without guidance</span><span><i className="ln s3" />With guidance</span></div></div>
          <LineChart label="CO2" yMin={0} xFmt={xFmt} yFmt={v => v.toFixed(v < 10 ? 1 : 0) + ' kg'} height={280} series={[
            { name: 'Without guidance', color: 'var(--series-2)', points: pts.map(p => [p.x, p.co2u, p.label]) },
            { name: 'With guidance', color: 'var(--series-3)', points: pts.map(p => [p.x, p.co2g, p.label]) },
          ]} />
        </div>
        <div className="card stack">
          <div className="section-head"><h2>How it is estimated</h2><span className="row"><span className="badge">SDG 11</span><span className="badge">SDG 13</span></span></div>
          <table className="tbl"><tbody>{BASIS.map(([a, b]) => <tr key={a}><th scope="row">{a}</th><td>{b}</td></tr>)}</tbody></table>
        </div>
      </div>
    </div>
  )
}
