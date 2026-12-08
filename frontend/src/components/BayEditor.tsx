import { useEffect, useRef, useState } from 'react'
import { api, token } from '../lib/api'
import { useLive } from '../lib/live'

type BayType = 'standard' | 'accessible' | 'ev' | 'reserved'
type Slot = { id: string; type: BayType; poly: number[][] }

export default function BayEditor({ onClose }: { onClose: () => void }) {
  const { cameraId } = useLive()
  const cameraQuery = cameraId ? `?camera_id=${encodeURIComponent(cameraId)}` : ''
  const cv = useRef<HTMLCanvasElement>(null)
  const [img, setImg] = useState<HTMLImageElement | null>(null)
  const [slots, setSlots] = useState<Slot[]>([])
  const [cur, setCur] = useState<number[][]>([])
  const [entrance, setEntrance] = useState<number[] | null>(null)
  const [mode, setMode] = useState<'bay' | 'entrance'>('bay')
  const [info, setInfo] = useState('Click 4 corners per bay')

  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    let url = ''
    api<{ slots: Slot[]; entrance: number[] }>(`/api/layout${cameraQuery}`).then(l => {
      setSlots(l.slots.map(s => ({ id: s.id, type: s.type ?? 'standard', poly: s.poly.map(p => [p[0], p[1]]) })))
      setEntrance(l.entrance)
    })
    token().then(t => {
      const im = new Image()
      im.onload = () => setImg(im)
      fetch(`/api/snapshot.jpg${cameraQuery}`, { headers: { Authorization: `Bearer ${t}` } })
        .then(r => r.blob()).then(b => { url = URL.createObjectURL(b); im.src = url })
    })
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') closeRef.current() }
    addEventListener('keydown', esc)
    return () => { removeEventListener('keydown', esc); if (url) URL.revokeObjectURL(url) }
  }, [cameraQuery]) // load once per opening; live-state re-renders must not reset the drawing

  useEffect(() => {
    const c = cv.current
    if (!c || !img) return
    c.width = img.width; c.height = img.height
    const ctx = c.getContext('2d')!
    ctx.drawImage(img, 0, 0)
    ctx.lineWidth = 2; ctx.font = 'bold 13px system-ui'
    for (const s of slots) {
      ctx.strokeStyle = '#0aac23'; ctx.fillStyle = 'rgba(10,172,35,.18)'
      ctx.beginPath(); s.poly.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.closePath(); ctx.fill(); ctx.stroke()
      const cx = s.poly.reduce((a, p) => a + p[0], 0) / s.poly.length, cy = s.poly.reduce((a, p) => a + p[1], 0) / s.poly.length
      ctx.fillStyle = '#fff'; ctx.fillText(s.id, cx - 10, cy + 4)
    }
    ctx.strokeStyle = ctx.fillStyle = '#fbb315'
    ctx.beginPath(); cur.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.stroke()
    cur.forEach(p => { ctx.beginPath(); ctx.arc(p[0], p[1], 4, 0, 7); ctx.fill() })
    if (entrance) {
      ctx.fillStyle = '#257de0'; ctx.beginPath(); ctx.arc(entrance[0], entrance[1], 9, 0, 7); ctx.fill()
      ctx.fillStyle = '#fff'; ctx.fillText('ENTRY', entrance[0] + 12, entrance[1] + 4)
    }
  }, [img, slots, cur, entrance])

  const click = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const c = e.currentTarget, r = c.getBoundingClientRect()
    const p = [Math.round((e.clientX - r.left) * c.width / r.width), Math.round((e.clientY - r.top) * c.height / r.height)]
    if (mode === 'entrance') { setEntrance(p); setMode('bay'); setInfo('Entrance set'); return }
    const next = [...cur, p]
    if (next.length === 4) { setSlots(s => [...s, { id: 'S' + (s.length + 1), type: 'standard', poly: next }]); setCur([]) } else setCur(next)
  }
  const auto = async () => {
    const r = await api<{ slots: Slot[] }>(`/api/hough${cameraQuery}`)
    setInfo(r.slots.length ? `${r.slots.length} bays detected` : 'No bay lines found')
    if (r.slots.length) setSlots(r.slots.map(s => ({ ...s, type: s.type ?? 'standard' })))
  }
  const save = async () => {
    try {
      const r = await api<{ message: string }>(`/api/layout${cameraQuery}`, { body: { slots, entrance } })
      setInfo(r.message); setTimeout(onClose, 600)
    } catch (err) { setInfo((err as Error).message) }
  }

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-labelledby="edTitle" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal-card">
        <div className="card-head"><h2 id="edTitle">Edit bays</h2><button className="btn btn-ghost" onClick={onClose}>Close</button></div>
        <div className="ed-tools">
          <button className="btn btn-ghost" onClick={auto}>Auto-detect</button>
          <button className="btn btn-ghost" onClick={() => { setMode('entrance'); setInfo('Click the entrance') }}>Set entrance</button>
          <button className="btn btn-ghost" onClick={() => cur.length ? setCur(cur.slice(0, -1)) : setSlots(slots.slice(0, -1))}>Undo</button>
          <button className="btn btn-ghost" onClick={() => { setSlots([]); setCur([]) }}>Clear</button>
          <button className="btn" onClick={save}>Save</button>
          <span className="muted">{info} · {slots.length} bays</span>
        </div>
        <div className="bay-type-list" aria-label="Bay types">
          {slots.map((s, i) => <label key={s.id + i}>{s.id}<select aria-label={`${s.id} type`} value={s.type}
            onChange={e => setSlots(all => all.map((b, j) => j === i ? { ...b, type: e.target.value as BayType } : b))}>
            <option value="standard">Standard</option><option value="accessible">Accessible</option>
            <option value="ev">EV charging</option><option value="reserved">Reserved</option>
          </select></label>)}
        </div>
        <div className="ed-canvas-wrap">{img ? <canvas ref={cv} onClick={click} /> : <div className="empty tall">Loading frame…</div>}</div>
      </div>
    </div>
  )
}
