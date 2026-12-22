import { useEffect, useRef, useState, type ReactNode } from 'react'
import { CircleCheck, CircleX, Maximize, ServerOff, TriangleAlert, VideoOff, type LucideIcon } from 'lucide-react'
import { api } from '../lib/api'
import { useAuth } from '../lib/auth'
import { MODEL_NAMES, pct } from '../lib/format'
import { useLive, type LiveState } from '../lib/live'
import { EmptyState, Skeleton } from '../ui/Bits'
import { Tip } from './Charts'

/** The annotated stream. Tickets are short-lived, so a broken stream asks for a new one. */
export function Feed({ big }: { big?: boolean }) {
  const { session } = useAuth()
  const { cameraId } = useLive()
  const box = useRef<HTMLDivElement>(null)
  const t = session?.access_token
  const [ticket, setTicket] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!t) return
    let active = true
    const q = cameraId ? `?camera_id=${encodeURIComponent(cameraId)}` : ''
    api<{ ticket: string }>(`/api/stream_ticket${q}`, { method: 'POST' })
      .then(res => { if (active) { setTicket(res.ticket); setFailed(false) } })
      .catch(() => { if (active) { setTicket(null); setFailed(true) } })
    return () => { active = false }
  }, [t, cameraId, attempt])
  return (
    <div className="feed" ref={box}>
      {failed ? (
        <EmptyState icon={VideoOff} title="Camera feed unavailable">
          <p>The stream did not start or was interrupted.</p>
          <button className="btn btn-ghost" onClick={() => { setFailed(false); setTicket(null); setAttempt(a => a + 1) }}>Try again</button>
        </EmptyState>
      ) : t && ticket ? (
        <img src={`/api/video_feed?ticket=${encodeURIComponent(ticket)}`} alt="Live annotated camera feed" onError={() => setFailed(true)} />
      ) : <span role="status">Connecting to the camera…</span>}
      {big && !failed && document.fullscreenEnabled && (
        <button className="btn btn-icon full-btn" aria-label="Toggle full screen"
          onClick={() => document.fullscreenElement ? document.exitFullscreen() : box.current?.requestFullscreen()}><Maximize /></button>
      )}
    </div>
  )
}

export function Led({ sign }: { sign?: { line1: string; line2: string; status: string } }) {
  return (
    <div className={'led ' + (sign?.status || '')}>
      <div className="led-1">{sign?.line1 ?? 'No data'}</div>
      <div className="led-2">{sign?.line2 ?? ''}</div>
    </div>
  )
}

export function Bays({ st, compact }: { st: LiveState; compact?: boolean }) {
  const [tip, setTip] = useState<{ i: number; x: number; y: number } | null>(null)
  if (st.needs_layout) return <div className="empty">No bays configured. An owner can draw them in Live view.</div>
  const rec = st.recommended ? st.recommended.index : -1
  const s = tip ? st.slots[tip.i] : null
  const show = (i: number, el: HTMLElement) => { const r = el.getBoundingClientRect(); setTip({ i, x: r.left + r.width / 2, y: r.bottom - 8 }) }
  return (
    <div className={'baymap' + (compact ? ' compact' : '')} onMouseLeave={() => setTip(null)}>
      {st.slots.map((b: any, i: number) => (
        <button type="button" key={b.id + i} className={`bay ${b.occupied ? 'occ' : 'free'}${i === rec ? ' rec' : ''}`}
          onMouseEnter={e => show(i, e.currentTarget)} onFocus={e => show(i, e.currentTarget)} onClick={e => show(i, e.currentTarget)} onBlur={() => setTip(null)}>
          {b.id}<small>{b.occupied ? (compact ? 'In use' : 'Occupied') : 'Free'}{i === rec ? ' · next' : ''}</small>
          {!compact && b.type && b.type !== 'standard' && <small>{b.type === 'ev' ? 'EV charging' : b.type[0].toUpperCase() + b.type.slice(1).replace('_', ' ')}</small>}
        </button>
      ))}
      {s && tip && <Tip x={tip.x} y={tip.y}>
        <div className="t-title">Bay {s.id} is {s.occupied ? 'occupied' : 'free'}</div>
        {Object.entries(s.probs as Record<string, number>).map(([m, p]) =>
          <div className="t-row" key={m}><span>{MODEL_NAMES[m]}</span><b>{pct(p)}</b></div>)}
      </Tip>}
    </div>
  )
}

const ICON: Record<string, LucideIcon> = { critical: CircleX, ok: CircleCheck }
export function Alerts({ alerts }: { alerts: { level: string; text: string }[] }) {
  const a = alerts?.length ? alerts : [{ level: 'ok', text: 'All systems normal' }]
  return <ul className="alerts">{a.map((x, i) => {
    const Icon = ICON[x.level] ?? TriangleAlert
    return <li key={i} className={x.level}><Icon aria-hidden="true" /><span>{x.text}</span></li>
  })}</ul>
}

export function Waiting() {
  const { state, conn } = useLive()
  if (conn === 'offline') return (
    <section className="card">
      <EmptyState icon={ServerOff} title="Processing server unreachable">
        <p>Start the backend on port 8010. This page reconnects by itself.</p>
      </EmptyState>
    </section>
  )
  return (
    <div className="stack">
      <p className="muted" role="status">Starting system… {state?.status_msg ?? ''}</p>
      <Skeleton height={92} /><Skeleton height={320} />
    </div>
  )
}

export function Msg({ m }: { m: { ok: boolean; text: string } | null }) {
  return <p className={'msg' + (m ? (m.ok ? ' good' : ' err') : '')} role="status">{m?.text}</p>
}

/** A range input that sends its value when the pointer or key is released, not on every step. */
export function Slider({ label, value, show, commit, ...range }: {
  label: string; value: number; show: (v: number) => ReactNode; commit: (v: number) => void
  min: number; max: number; step: number; disabled?: boolean
}) {
  const [draft, setDraft] = useState<number | null>(null)
  const timer = useRef(0)
  useEffect(() => () => clearTimeout(timer.current), [])
  const done = () => {
    if (draft == null) return
    commit(draft)
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setDraft(null), 1200) // until the server state catches up
  }
  return (
    <label className="field"><span>{label} <b className="value">{show(draft ?? value)}</b></span>
      <input type="range" {...range} value={draft ?? value} onChange={e => { clearTimeout(timer.current); setDraft(+e.target.value) }}
        onPointerUp={done} onKeyUp={done} />
    </label>
  )
}
