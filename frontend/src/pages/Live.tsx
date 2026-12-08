import { useCallback, useEffect, useState } from 'react'
import BayEditor from '../components/BayEditor'
import { Bays, Feed, Led, Msg, Waiting } from '../components/Widgets'
import { api, upload } from '../lib/api'
import { useAuth } from '../lib/auth'
import { MODEL_NAMES } from '../lib/format'
import { useLive } from '../lib/live'

type Kind = 'sim' | 'video' | 'dataset' | 'webcam'

export default function Live() {
  const { state: st, cameraId } = useLive()
  const { member } = useAuth()
  const owner = member?.role === 'owner'
  const [sources, setSources] = useState<{ videos: string[]; pklot: Record<string, number> }>({ videos: [], pklot: {} })
  const [tab, setTab] = useState<Kind | null>(null)
  const [video, setVideo] = useState('')
  const [url, setUrl] = useState('')
  const [lot, setLot] = useState('')
  const [cam, setCam] = useState(0)
  const [prog, setProg] = useState<number | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [sens, setSens] = useState<number | null>(null)
  const [editor, setEditor] = useState(false)
  const cameraQuery = cameraId ? `?camera_id=${encodeURIComponent(cameraId)}` : ''

  const loadSources = useCallback(() => api(`/api/sources${cameraQuery}`).then(s => {
    setSources(s)
    setVideo(v => v || s.videos[0] || '')
    setLot(l => l || Object.keys(s.pklot)[0] || '')
  }).catch(() => {}), [cameraQuery])
  useEffect(() => { loadSources() }, [loadSources])

  if (!st?.source || st.status !== 'running') return <Waiting />
  const kind: Kind = st.source.key.startsWith('webcam') ? 'webcam' : st.source.kind === 'url' ? 'video' : st.source.kind
  const active = tab ?? kind

  const run = async (p: Promise<any>) => {
    setMsg({ ok: true, text: 'Connecting…' })
    try { const r = await p; setMsg({ ok: r.ok !== false, text: r.message }) } catch (e) { setMsg({ ok: false, text: (e as Error).message }) }
  }
  const setSource = (spec: object) => run(api(`/api/source${cameraQuery}`, { body: spec }))
  const control = (body: object) => run(api(`/api/control${cameraQuery}`, { body }))
  const onFile = async (f: File | undefined) => {
    if (!f) return
    setProg(0); setMsg({ ok: true, text: `Uploading ${f.name}…` })
    try { const r = await upload(f, setProg, cameraQuery); setMsg({ ok: r.ok, text: r.message }); loadSources() }
    catch (e) { setMsg({ ok: false, text: (e as Error).message }) }
    setProg(null)
  }

  return (
    <section className="page">
      <div className="grid g-live">
        <div className="card">
          <div className="card-head">
            <h2>{member?.site.camera ?? 'Camera'}</h2>
            <div className="chips"><span className="chip">Bays: {st.layout_mode}</span><span className="chip">{st.fps} fps</span><span className="chip">{MODEL_NAMES[st.method]}</span></div>
          </div>
          <Feed big />
          <div className="legend-row"><span><i className="sw free" />Free</span><span><i className="sw occ" />Occupied</span><span><i className="sw rec" />Next assigned</span></div>
        </div>
        <div className="col">
          <div className="card"><div className="card-head"><h2>Entry sign</h2></div><Led sign={st.sign} /></div>
          <div className="card">
            <div className="card-head"><h2>Video source</h2></div>
            <div className="seg-group" role="tablist">
              {(['sim', 'video', 'dataset', 'webcam'] as Kind[]).map(k => (
                <button key={k} role="tab" aria-selected={active === k} className={'seg' + (active === k ? ' active' : '')} disabled={!owner}
                  onClick={() => { setTab(k); if (k === 'sim') setSource({ kind: 'sim' }) }}>
                  {{ sim: 'Demo', video: 'Recording', dataset: 'Dataset', webcam: 'Camera' }[k]}
                </button>))}
            </div>
            {owner && active === 'video' && <div className="src-opts">
              <select value={video} onChange={e => setVideo(e.target.value)} aria-label="Recording">
                {sources.videos.length ? sources.videos.map(v => <option key={v}>{v}</option>) : <option value="">No recordings</option>}
              </select>
              <div className="row">
                <button className="btn" disabled={!video} onClick={() => setSource({ kind: 'video', file: video })}>Play</button>
                <label className="btn btn-ghost">Upload…<input type="file" accept="video/*" hidden onChange={e => onFile(e.target.files?.[0])} /></label>
              </div>
              <input type="text" placeholder="rtsp://… or http://…" aria-label="Stream URL" value={url} onChange={e => setUrl(e.target.value)} />
              <button className="btn btn-ghost" disabled={!url.trim()} onClick={() => setSource({ kind: 'url', url: url.trim() })}>Connect stream</button>
              {prog != null && <div className="progress"><div style={{ width: `${prog * 100}%` }} /></div>}
            </div>}
            {owner && active === 'dataset' && <div className="src-opts">
              <select value={lot} onChange={e => setLot(e.target.value)} aria-label="Dataset lot">
                {Object.keys(sources.pklot).length ? Object.entries(sources.pklot).map(([k, n]) => <option key={k} value={k}>PKLot {k} · {n} images</option>)
                  : <option value="">No dataset downloaded</option>}
              </select>
              <button className="btn" disabled={!lot} onClick={() => setSource({ kind: 'dataset', lot })}>Start replay</button>
            </div>}
            {owner && active === 'webcam' && <div className="src-opts">
              <input type="number" min={0} max={9} value={cam} onChange={e => setCam(+e.target.value)} aria-label="Camera index" />
              <button className="btn" onClick={() => setSource({ kind: 'webcam', index: cam })}>Connect</button>
            </div>}
            <Msg m={msg} />
          </div>
          <div className="card">
            <div className="card-head"><h2>Detection</h2></div>
            <label className="field">Model
              <select value={st.method} disabled={!owner} onChange={e => control({ method: e.target.value })}>
                {['ensemble', 'cnn', 'hog_svm', 'threshold'].map(m => <option key={m} value={m} disabled={!st.methods_available.includes(m)}>{MODEL_NAMES[m]}</option>)}
              </select>
            </label>
            <label className="field"><span>Threshold sensitivity <output>{(sens ?? st.sensitivity).toFixed(2)}</output></span>
              <input type="range" min={0.4} max={2.5} step={0.05} disabled={!owner} value={sens ?? st.sensitivity}
                onChange={e => setSens(+e.target.value)}
                onPointerUp={() => { if (sens != null) { control({ sensitivity: sens }); setTimeout(() => setSens(null), 1200) } }} />
            </label>
            {owner && <div className="row">
              <button className="btn btn-ghost" onClick={() => control({ recalibrate: true })}>Auto-calibrate bays</button>
              <button className="btn btn-ghost" onClick={() => setEditor(true)}>Edit bays</button>
            </div>}
          </div>
        </div>
      </div>
      <div className="card">
        <div className="card-head"><h2>Bay status</h2><span className="muted">{st.total} bays</span></div>
        <Bays st={st} />
      </div>
      {editor && <BayEditor onClose={() => setEditor(false)} />}
    </section>
  )
}
