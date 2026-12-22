import { useEffect, useRef, useState } from 'react'
import { api, token } from '../lib/api'
import { useLive } from '../lib/live'
import { Button } from '../ui/Button'
import { Dialog } from '../ui/Dialog'

type BayType = 'standard' | 'accessible' | 'ev' | 'reserved'
type Slot = { id: string; type: BayType; poly: number[][] }

export default function BayEditor({ onClose }: { onClose: () => void }) {
  const { cameraId } = useLive()
  const cameraQuery = cameraId ? `?camera_id=${encodeURIComponent(cameraId)}` : ''
  const cv = useRef<HTMLCanvasElement>(null)
  const [img, setImg] = useState<HTMLImageElement | null>(null)
  const [slots, setSlots] = useState<Slot[]>([])
  const [failed, setFailed] = useState(false)
  const [cur, setCur] = useState<number[][]>([])
  const [entrance, setEntrance] = useState<number[] | null>(null)
  const [mode, setMode] = useState<'bay' | 'entrance'>('bay')
  const [info, setInfo] = useState('Click 4 corners per bay')

  useEffect(() => {
    let url = ''
    api<{ slots: Slot[]; entrance: number[] }>(`/api/layout${cameraQuery}`).then(l => {
      setSlots(l.slots.map(s => ({ id: s.id, type: s.type ?? 'standard', poly: s.poly.map(p => [p[0], p[1]]) })))
      setEntrance(l.entrance)
    }).catch(e => setInfo((e as Error).message))
    token().then(t => {
      const im = new Image()
      im.onload = () => setImg(im)
      im.onerror = () => setFailed(true)
      return fetch(`/api/snapshot.jpg${cameraQuery}`, { headers: { Authorization: `Bearer ${t}` } })
        .then(r => r.blob()).then(b => { url = URL.createObjectURL(b); im.src = url })
    }).catch(() => setFailed(true))
    return () => { if (url) URL.revokeObjectURL(url) }
  }, [cameraQuery]) // load once per opening; live-state re-renders must not reset the drawing

  useEffect(() => {
    const c = cv.current
    if (!c || !img) return
    c.width = img.width; c.height = img.height
    const ctx = c.getContext('2d')!
    ctx.drawImage(img, 0, 0)
    ctx.lineWidth = 2; ctx.font = '600 15px Overpass, system-ui'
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
    try {
    const r = await api<{ slots: Slot[] }>(`/api/hough${cameraQuery}`)
    setInfo(r.slots.length ? `${r.slots.length} bays detected` : 'No bay lines found')
    if (r.slots.length) setSlots(r.slots.map(s => ({ ...s, type: s.type ?? 'standard' })))
    } catch (err) { setInfo((err as Error).message) }
  }
  const save = async () => {
    try {
      const r = await api<{ message: string }>(`/api/layout${cameraQuery}`, { body: { slots, entrance } })
      setInfo(r.message); setTimeout(onClose, 600)
    } catch (err) { setInfo((err as Error).message) }
  }

  return (
    <Dialog title="Edit bays" kind="wide" close={onClose}>
      <div className="stack">
        <div className="ed-tools">
          <Button variant="ghost" onClick={auto}>Auto-detect</Button>
          <Button variant="ghost" onClick={() => { setMode('entrance'); setInfo('Click the entrance') }}>Set entrance</Button>
          <Button variant="ghost" onClick={() => cur.length ? setCur(cur.slice(0, -1)) : setSlots(slots.slice(0, -1))}>Undo</Button>
          <Button variant="ghost" onClick={() => { setSlots([]); setCur([]) }}>Clear</Button>
          <Button onClick={save}>Save</Button>
          <span className="muted" role="status">{info}, {slots.length} bays</span>
        </div>
        <div className="ed-canvas-wrap">{img ? <canvas ref={cv} onClick={click} aria-label="Camera frame. Click four corners to add a bay." />
          : <div className="empty-state">{failed ? 'The camera frame could not be loaded. Close this and try again.' : 'Loading frame…'}</div>}</div>
        {!!slots.length && <div className="bay-type-list" role="group" aria-label="Bay types">
          {slots.map((s, i) => <label key={s.id + i}>{s.id}<select className="select" aria-label={`${s.id} type`} value={s.type}
            onChange={e => setSlots(all => all.map((b, j) => j === i ? { ...b, type: e.target.value as BayType } : b))}>
            <option value="standard">Standard</option><option value="accessible">Accessible</option>
            <option value="ev">EV charging</option><option value="reserved">Reserved</option>
          </select></label>)}
        </div>}
      </div>
    </Dialog>
  )
}
