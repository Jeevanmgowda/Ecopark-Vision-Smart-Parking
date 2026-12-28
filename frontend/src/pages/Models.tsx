import { useCallback, useEffect, useRef, useState } from 'react'
import { Check } from 'lucide-react'
import { HBars } from '../components/Charts'
import { api } from '../lib/api'
import { useAuth } from '../lib/auth'
import { dt, MODEL_NAMES, pct1 } from '../lib/format'
import { useLive } from '../lib/live'
import { supabase } from '../lib/supabase'
import { Button } from '../ui/Button'
import { toast } from '../ui/messages'

export default function Models() {
  const { member } = useAuth()
  const { state } = useLive()
  const [runs, setRuns] = useState<{ id: number; created_at: string; report: any; is_active?: boolean; artifacts?: Record<string, string> }[]>([])
  const [sel, setSel] = useState(0)
  const [local, setLocal] = useState<any>(null)
  const owner = member?.role === 'owner'

  const load = useCallback(async () => {
    const { data } = await supabase.from('model_runs').select('*').order('created_at', { ascending: false }).limit(20)
    setRuns(data || [])
    if (!data?.length) setLocal(await api('/api/metrics').catch(() => null))
  }, [])
  useEffect(() => { load() }, [load])

  const run = async (work: () => Promise<unknown>, done: string) => {
    try { await work(); toast(done) } catch (e) { toast((e as Error).message, true) }
  }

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
    <div className="stack">
      <div className="card stack">
        <div className="section-head">
          <div><h2>Test results</h2>{m?.dataset && <p>{m.dataset.total.toLocaleString()} images, tested on held-out {m.dataset.test_groups.join(', ')}</p>}</div>
          <div className="row wrap">
            {runs.length > 1 && <select className="select" value={sel} onChange={e => setSel(+e.target.value)} aria-label="Training run" style={{ width: 'auto' }}>
              {runs.map((r, i) => <option key={r.id} value={i}>{dt(r.created_at)}{r.is_active ? ' (Active)' : ''}</option>)}</select>}
            {curRun?.is_active && <span className="badge free"><Check aria-hidden="true" />Active</span>}
            {owner && curRun && !curRun.is_active && (
              <Button variant="ghost" onClick={() => run(async () => { await api(`/api/models/${curRun.id}/activate`, { method: 'POST', body: {} }); await load() }, 'Model activated.')}>Activate</Button>
            )}
            {owner && <Button variant="ghost" onClick={() => run(async () => { await api('/api/reload_models', { body: {} }); await load() }, 'Models reloaded.')}>Reload</Button>}
            {owner && <Button disabled={training?.running} onClick={() => run(() => api('/api/retrain', { body: {} }), 'Training started.')}>{training?.running ? 'Training…' : 'Retrain'}</Button>}
          </div>
        </div>
        <div className="table-wrap" tabIndex={0}><table className="tbl">
          {m?.models ? <>
            <thead><tr><th>Model</th><th className="right">Accuracy</th><th className="right">Precision</th><th className="right">Recall</th><th className="right">F1</th><th className="right">Latency / bay</th></tr></thead>
            <tbody>{order.map(k => { const r = m.models[k]; return (
              <tr key={k}><th scope="row" className="nowrap">{MODEL_NAMES[k]} {k === best && <span className="badge free best">Best</span>}</th><td className="right">{pct1(r.accuracy)}</td>
                <td className="right">{pct1(r.precision)}</td><td className="right">{pct1(r.recall)}</td><td className="right">{r.f1.toFixed(3)}</td>
                <td className="right">{r.ms_per_slot != null ? r.ms_per_slot.toFixed(2) + ' ms' : '–'}</td></tr>) })}</tbody>
          </> : <tbody><tr><td className="muted">No trained models</td></tr></tbody>}
        </table></div>
        {training && <pre className="console-log" tabIndex={0} aria-label="Training log">{training.log.slice(-12).join('\n')}</pre>}
      </div>
      <div className="cols">
        <div className="card stack"><div className="section-head"><h2>By site / camera</h2></div><HBars rows={rows(pick?.per_group)} fmt={pct1} max={1} /></div>
        <div className="card stack"><div className="section-head"><h2>By weather / light</h2></div><HBars rows={rows(pick?.per_weather)} fmt={pct1} max={1} /></div>
      </div>
    </div>
  )
}
