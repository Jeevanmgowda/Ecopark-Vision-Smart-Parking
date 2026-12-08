import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import { useAuth } from '../lib/auth'
import { useLive, type LiveState } from '../lib/live'
import { MODEL_NAMES, pct } from '../lib/format'
import { Tip } from './Charts'
import Icon from './Icon'

export function Feed({ big }: { big?: boolean }) {
  const { session } = useAuth()
  const { cameraId } = useLive()
  const t = session?.access_token
  const [ticket, setTicket] = useState<string | null>(null)
  useEffect(() => {
    if (!t) return
    let active = true
    const q = cameraId ? `?camera_id=${encodeURIComponent(cameraId)}` : ''
    api<{ ticket: string }>(`/api/stream_ticket${q}`, { method: 'POST' })
      .then(res => { if (active) setTicket(res.ticket) })
      .catch(() => { if (active) setTicket(null) })
    return () => { active = false }
  }, [t, cameraId])
  return (
    <div className={'feed' + (big ? ' big' : '')}>
      {t && ticket ? <img src={`/api/video_feed?ticket=${encodeURIComponent(ticket)}`} alt="Live annotated camera feed" /> : null}
    </div>
  )
}

export function Led({ sign }: { sign?: { line1: string; line2: string; status: string } }) {
  return (
    <div className={'led ' + (sign?.status || '')}>
      <div className="led-1">{sign?.line1 ?? '----'}</div>
      <div className="led-2">{sign?.line2 ?? ''}</div>
    </div>
  )
}

export function Bays({ st, compact }: { st: LiveState; compact?: boolean }) {
  const [hover, setHover] = useState<{ i: number; cx: number; cy: number } | null>(null)
  if (st.needs_layout) return <div className="empty">No bays configured</div>
  const rec = st.recommended ? st.recommended.index : -1
  const s = hover ? st.slots[hover.i] : null
  return (
    <div className={'baymap' + (compact ? ' compact' : '')} onMouseLeave={() => setHover(null)}>
      {st.slots.map((b: any, i: number) => (
        <div key={b.id + i} className={`bay ${b.occupied ? 'occ' : 'free'}${i === rec ? ' rec' : ''}`}
          onMouseMove={e => setHover({ i, cx: e.clientX, cy: e.clientY })}>
          {b.id}<small>{b.type && b.type !== 'standard' ? `${b.type.replace('_', ' ')} · ` : ''}{b.occupied ? 'Occupied' : 'Free'}</small>
        </div>
      ))}
      {s && hover && <Tip x={hover.cx} y={hover.cy}>
        <div className="t-title">Bay {s.id} · {s.occupied ? 'occupied' : 'free'}</div>
        {Object.entries(s.probs as Record<string, number>).map(([m, p]) =>
          <div className="t-row" key={m}><span>{MODEL_NAMES[m]}</span><b>{pct(p)}</b></div>)}
      </Tip>}
    </div>
  )
}

const ICON: Record<string, string> = { critical: 'x', serious: 'alert', warning: 'alert', ok: 'ok' }
export function Alerts({ alerts }: { alerts: { level: string; text: string }[] }) {
  const a = alerts?.length ? alerts : [{ level: 'ok', text: 'All systems normal' }]
  return <ul className="alerts">{a.map((x, i) => <li key={i} className={x.level}><Icon name={ICON[x.level]} />{x.text}</li>)}</ul>
}

export function Waiting() {
  const { state, conn } = useLive()
  return (
    <div className="page"><div className="card"><div className="empty tall">
      {conn === 'offline' ? 'Processing server unreachable — start the backend on port 8010.'
        : `Starting system… ${state?.status_msg ?? ''}`}
    </div></div></div>
  )
}

export function Msg({ m }: { m: { ok: boolean; text: string } | null }) {
  return <p className={'msg' + (m ? (m.ok ? ' good' : ' err') : '')}>{m?.text}</p>
}
