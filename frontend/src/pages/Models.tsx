import { useCallback, useEffect, useRef, useState } from 'react'
import { HBars } from '../components/Charts'
import { api } from '../lib/api'
import { useAuth } from '../lib/auth'
import { dt, MODEL_NAMES, pct1 } from '../lib/format'
import { useLive } from '../lib/live'
import { supabase } from '../lib/supabase'

export default function Models() {
  const { member } = useAuth()
  const { state } = useLive()
  const [runs, setRuns] = useState<{ id: number; created_at: string; report: any; is_active?: boolean; artifacts?: Record<string, string> }[]>([])
  const [sel, setSel] = useState(0)
  const [local, setLocal] = useState<any>(null)
  const [busyAct, setBusyAct] = useState(false)
  const owner = member?.role === 'owner'

  const load = useCallback(async () => {
    const { data } = await supabase.from('model_runs').select('*').order('created_at', { ascending: false }).limit(20)
    setRuns(data || [])
    if (!data?.length) setLocal(await api('/api/metrics').catch(() => null))
  }, [])
  useEffect(() => { load() }, [load])

  const training = state?.training
  const was = useRef(false)
  useEffect(() => {
    if (was.current && training && !training.running) load()
    was.current = !!training?.running
  }, [training, load])

  const curRun = runs[sel]
  const m = curRun?.report ?? local
  const order = m?.models ? ['ensemble', 'cnn', 'hog_svm', 'threshold'].filter(k => m.models[k]) : []
  const best = order.slice().sort((a, b) => m.models[b].accuracy - m.models[a].accuracy)[0]
  const pick = m?.models ? (m.models.ensemble || m.models[best]) : null
  const rows = (o: Record<string, number> = {}) => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([name, value]) => ({ name, value }))

  return (
    <section className="page">
      <div className="card">
        <div className="card-head">
          <h2>Test results {m?.dataset && <span className="muted">· {m.dataset.total.toLocaleString()} images · held-out: {m.dataset.test_groups.join(', ')}</span>}</h2>
          <div className="row nomb">
            {runs.length > 1 && <select value={sel} onChange={e => setSel(+e.target.value)} aria-label="Training run" style={{ width: 'auto' }}>
              {runs.map((r, i) => <option key={r.id} value={i}>{dt(r.created_at)}{r.is_active ? ' (Active)' : ''}</option>)}</select>}
            {curRun?.is_active && <span className="live-pill ok"><i className="dot" />Active</span>}
            {owner && curRun && !curRun.is_active && (
              <button className="btn btn-ghost" disabled={busyAct} onClick={async () => {
                setBusyAct(true)
                try { await api(`/api/models/${curRun.id}/activate`, { method: 'POST', body: {} }); await load() }
                finally { setBusyAct(false) }
              }}>{busyAct ? 'Activating…' : 'Activate'}</button>
            )}
            {owner && <button className="btn btn-ghost" onClick={async () => { await api('/api/reload_models', { body: {} }); load() }}>Reload</button>}
            {owner && <button className="btn" disabled={training?.running} onClick={() => api('/api/retrain', { body: {} })}>Retrain</button>}
          </div>
        </div>
        <div className="table-wrap"><table className="tbl">
          {m?.models ? <>
            <thead><tr><th>Model</th><th className="num">Accuracy</th><th className="num">Precision</th><th className="num">Recall</th><th className="num">F1</th><th className="num">Latency / bay</th></tr></thead>
            <tbody>{order.map(k => { const r = m.models[k]; return (
              <tr key={k} className={k === best ? 'best' : ''}><td>{MODEL_NAMES[k]}</td><td className="num">{pct1(r.accuracy)}</td>
                <td className="num">{pct1(r.precision)}</td><td className="num">{pct1(r.recall)}</td><td className="num">{r.f1.toFixed(3)}</td>
                <td className="num">{r.ms_per_slot != null ? r.ms_per_slot.toFixed(2) + ' ms' : '—'}</td></tr>) })}</tbody>
          </> : <tbody><tr><td className="muted">No trained models</td></tr></tbody>}
        </table></div>
        {training && <pre className="log">{training.log.slice(-12).join('\n')}</pre>}
      </div>
      <div className="grid g-2">
        <div className="card"><div className="card-head"><h2>By site / camera</h2></div><HBars rows={rows(pick?.per_group)} fmt={pct1} max={1} /></div>
        <div className="card"><div className="card-head"><h2>By weather / light</h2></div><HBars rows={rows(pick?.per_weather)} fmt={pct1} max={1} /></div>
      </div>
    </section>
  )
}
