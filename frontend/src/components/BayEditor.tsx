import { useEffect, useMemo, useRef, useState } from 'react'
import { api, token } from '../lib/api'
import { useLive } from '../lib/live'
import BayStudio, { type BayClient } from '../parking/BayStudio'
import type { Shape } from '../parking/geometry'

/** The shared bay studio inside this dashboard's dialog, plus the entrance marker its guidance needs. */
export default function BayEditor({ onClose }: { onClose: () => void }) {
  const { cameraId } = useLive()
  const cameraQuery = cameraId ? `?camera_id=${encodeURIComponent(cameraId)}` : ''
  const [img, setImg] = useState('')
  const [layout, setLayout] = useState<{ slots: Shape[]; size: number[] } | null>(null)
  const [entrance, setEntrance] = useState<number[] | null>(null)
  const [placing, setPlacing] = useState(false)
  const [error, setError] = useState('')
  const place = useRef(entrance)
  place.current = entrance

  const client = useMemo<BayClient>(() => {
    const url = (path: string) => {
      const [p, q] = path.split('?')
      const query = [cameraQuery.slice(1), q].filter(Boolean).join('&')
      return `/api/bays${p}${query ? '?' + query : ''}`
    }
    return {
      call: async (path, body) => {
        if (!(body instanceof FormData)) return api(url(path), body ? { body } : undefined)
        const r = await fetch(url(path), { method: 'POST', headers: { Authorization: `Bearer ${await token()}` }, body })
        const data = await r.json().catch(() => ({}))
        if (!r.ok) throw new Error(data.detail || 'Upload failed')
        return data
      },
      file: async path => {
        const r = await fetch(url(path), { headers: { Authorization: `Bearer ${await token()}` } })
        if (!r.ok) throw new Error('Download failed')
        return URL.createObjectURL(await r.blob())
      },
      quick: async () => (await api<{ slots: Shape[] }>(`/api/hough${cameraQuery}`)).slots,
      save: slots => api(`/api/layout${cameraQuery}`, { body: { slots, entrance: place.current } }),
    }
  }, [cameraQuery])

  useEffect(() => {
    let url = ''
    api<{ slots: Shape[]; entrance: number[]; frame_size?: number[] }>(`/api/layout${cameraQuery}`).then(l => {
      setLayout({ slots: l.slots.map(s => ({ ...s, type: s.type ?? 'standard' })), size: l.frame_size ?? [960, 540] })
      setEntrance(l.entrance)
    }).catch(e => setError(e.message))
    token().then(t => fetch(`/api/snapshot.jpg${cameraQuery}`, { headers: { Authorization: `Bearer ${t}` } }))
      .then(r => r.blob()).then(b => { url = URL.createObjectURL(b); setImg(url) }).catch(e => setError(e.message))
    return () => { if (url) URL.revokeObjectURL(url) }
  }, [cameraQuery]) // load once per opening; live-state re-renders must not reset the drawing

  const r = (layout?.size[0] ?? 960) / 110
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-labelledby="edTitle"
      onKeyDown={e => { if (e.key === 'Escape') onClose() }}
      onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal-card">
        <div className="card-head"><h2 id="edTitle">Edit bays</h2><button className="btn btn-ghost" onClick={onClose}>Close</button></div>
        {error && <p role="alert">{error}</p>}
        {layout ? <BayStudio client={client} image={img} size={layout.size} saved={layout.slots} onClose={onClose}
          onSaved={() => setTimeout(onClose, 600)}
          extra={<button className="btn btn-ghost" aria-pressed={placing} onClick={() => setPlacing(!placing)}>{placing ? 'Click the entrance' : 'Set entrance'}</button>}
          onPlace={placing ? p => { setEntrance(p.map(Math.round)); setPlacing(false) } : undefined}
          overlay={entrance && <g pointerEvents="none"><circle cx={entrance[0]} cy={entrance[1]} r={r} fill="#257de0" stroke="#fff" />
            <text x={entrance[0] + r * 1.4} y={entrance[1] + r / 2} fill="#fff" fontSize={r * 1.6} fontWeight={700}>ENTRY</text></g>} />
          : !error && <div className="empty tall">Loading frame…</div>}
      </div>
    </div>
  )
}
