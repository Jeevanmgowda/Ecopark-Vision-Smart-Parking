import { LineChart } from '../components/Charts'
import { Waiting } from '../components/Widgets'
import { kg } from '../lib/format'
import { useHistory } from '../lib/history'
import { useLive } from '../lib/live'

const BASIS = [
  ['Unguided search', 't₀ / (1 − occupancy), t₀ 45 s, max 15 min'],
  ['Guided drive', '3 m/s, entrance → bay'],
  ['Crawl fuel use', '1.5 L/h'],
  ['CO₂ factor', '2.31 kg/L petrol · 2.68 kg/L diesel'],
  ['Fleet mix', '70% petrol · 30% diesel'],
  ['Misguidance', '+60 s re-search'],
]

export default function Sustainability() {
  const { state: st } = useLive()
  const { pts, xFmt } = useHistory()
  if (!st?.source || st.status !== 'running') return <Waiting />
  const e = st.emissions
  return (
    <section className="page">
      <div className="kpis k3">
        <div className="card kpi"><span className="k-label">CO₂ avoided</span><span className="k-value">{kg(e.co2_kg_saved)} kg</span>
          <span className="k-sub">{e.reduction_pct.toFixed(0)}% lower than unguided searching</span></div>
        <div className="card kpi"><span className="k-label">Idling avoided</span>
          <span className="k-value">{Math.max(0, e.search_min_unguided - e.search_min_guided).toFixed(0)} min</span>
          <span className="k-sub">{e.cars} vehicles guided · {e.turned_away_saved} kept out when full</span></div>
        <div className="card kpi"><span className="k-label">Fuel saved</span><span className="k-value">{e.fuel_l_saved.toFixed(2)} L</span>
          <span className="k-sub">{e.currency} {Math.round(e.money_saved).toLocaleString()} for drivers</span></div>
      </div>
      <div className="grid g-2-1">
        <div className="card">
          <div className="card-head"><h2>CO₂ from bay searching</h2>
            <div className="seg-legend"><span><i className="ln s2" />Without guidance</span><span><i className="ln s3" />With guidance</span></div></div>
          <LineChart label="CO2" yMin={0} xFmt={xFmt} yFmt={v => v.toFixed(v < 10 ? 1 : 0) + ' kg'} height={280} series={[
            { name: 'Without guidance', color: 'var(--series-2)', points: pts.map(p => [p.x, p.co2u, p.label]) },
            { name: 'With guidance', color: 'var(--series-3)', points: pts.map(p => [p.x, p.co2g, p.label]) },
          ]} />
        </div>
        <div className="card">
          <div className="card-head"><h2>Basis</h2><span className="tags"><span className="tag">SDG 11</span><span className="tag">SDG 13</span></span></div>
          <table className="tbl kv"><tbody>{BASIS.map(([a, b]) => <tr key={a}><td>{a}</td><td>{b}</td></tr>)}</tbody></table>
        </div>
      </div>
    </section>
  )
}
