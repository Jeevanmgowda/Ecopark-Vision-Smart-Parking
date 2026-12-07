import { useEffect, useState, type FormEvent } from 'react'
import { Msg } from '../components/Widgets'
import { api } from '../lib/api'
import { useAuth } from '../lib/auth'
import { hhmm } from '../lib/format'
import { useLive } from '../lib/live'
import { supabase } from '../lib/supabase'

type M = { ok: boolean; text: string } | null
const TKEYS = [['first_hour', 'First hour', true], ['per_additional_hour', 'Each additional hour', true],
  ['daily_max', 'Daily maximum', true], ['grace_minutes', 'Grace period (min)', false]] as const

function Tariff() {
  const { member, refreshSite } = useAuth()
  const { state } = useLive()
  const owner = member?.role === 'owner'
  const base = member?.site.tariff && Object.keys(member.site.tariff).length ? member.site.tariff : state?.business?.tariff
  const [t, setT] = useState<Record<string, number>>({})
  const [msg, setMsg] = useState<M>(null)
  useEffect(() => { if (base && !Object.keys(t).length) setT(base) }, [base, t])
  const sym = base?.currency_symbol ?? '₹'
  const save = async (e: FormEvent) => {
    e.preventDefault()
    try {
      await api('/api/tariff', { method: 'PUT', body: Object.fromEntries(TKEYS.map(([k]) => [k, +t[k]])) })
      await refreshSite()
      setMsg({ ok: true, text: 'Tariff saved' })
    } catch (err) { setMsg({ ok: false, text: (err as Error).message }) }
  }
  return (
    <div className="card">
      <div className="card-head"><h2>Tariff</h2>{!owner && <span className="muted">view only</span>}</div>
      <form className="form" onSubmit={save}>
        {TKEYS.map(([k, label, cur]) => (
          <label className="field" key={k}><span>{label}{cur ? ` (${sym})` : ''}</span>
            <input type="number" min={0} step={1} disabled={!owner} value={t[k] ?? ''} onChange={e => setT({ ...t, [k]: +e.target.value })} /></label>
        ))}
        {owner && <button className="btn" type="submit">Save tariff</button>}
        <Msg m={msg} />
      </form>
    </div>
  )
}

function Simulation() {
  const { state: st } = useLive()
  const { member } = useAuth()
  const [arr, setArr] = useState<number | null>(null)
  const [spd, setSpd] = useState<number | null>(null)
  const [hour, setHour] = useState<number | null>(null)
  if (!st?.sim || member?.role !== 'owner') return null
  const control = (b: object) => api('/api/control', { body: b }).catch(() => {})
  const commit = (b: object, clear: () => void) => { control(b); setTimeout(clear, 1200) }
  const h = hour ?? (st.sim.hour_override ?? -1)
  return (
    <div className="card">
      <div className="card-head"><h2>Demo simulation</h2><span className="muted">{st.clock}</span></div>
      <label className="field"><span>Traffic demand <output>{(arr ?? st.sim.arrival_multiplier).toFixed(1)}×</output></span>
        <input type="range" min={0.2} max={3} step={0.1} value={arr ?? st.sim.arrival_multiplier} onChange={e => setArr(+e.target.value)}
          onPointerUp={() => arr != null && commit({ arrival_multiplier: arr }, () => setArr(null))} /></label>
      <label className="field"><span>Time speed <output>{spd ?? st.sim.seconds_per_frame} s/frame</output></span>
        <input type="range" min={5} max={120} step={5} value={spd ?? st.sim.seconds_per_frame} onChange={e => setSpd(+e.target.value)}
          onPointerUp={() => spd != null && commit({ seconds_per_frame: spd }, () => setSpd(null))} /></label>
      <label className="field"><span>Lighting <output>{h < 0 ? 'Auto' : hhmm(h)}</output></span>
        <input type="range" min={-1} max={23.5} step={0.5} value={h} onChange={e => setHour(+e.target.value)}
          onPointerUp={() => hour != null && commit({ hour_override: hour < 0 ? 'auto' : hour }, () => setHour(null))} /></label>
      <div className="row">
        <button className="btn" onClick={() => control({ paused: !st.paused })}>{st.paused ? 'Resume' : 'Pause'}</button>
        <button className="btn btn-ghost" onClick={() => control({ reset: true })}>Reset</button>
      </div>
    </div>
  )
}

function Account() {
  const { member } = useAuth()
  const [f, setF] = useState({ current: '', next: '', confirm: '' })
  const [msg, setMsg] = useState<M>(null)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (f.next !== f.confirm) return setMsg({ ok: false, text: 'Passwords do not match' })
    if (f.next.length < 8) return setMsg({ ok: false, text: 'Use at least 8 characters' })
    const re = await supabase.auth.signInWithPassword({ email: member!.email, password: f.current })
    if (re.error) return setMsg({ ok: false, text: 'Current password is incorrect' })
    const { error } = await supabase.auth.updateUser({ password: f.next })
    setMsg(error ? { ok: false, text: error.message } : { ok: true, text: 'Password updated' })
    if (!error) setF({ current: '', next: '', confirm: '' })
  }
  return (
    <div className="card">
      <div className="card-head"><h2>Account</h2><span className="muted">{member?.email}</span></div>
      <form className="form" onSubmit={submit}>
        <label className="field">Current password<input type="password" autoComplete="current-password" required value={f.current} onChange={e => setF({ ...f, current: e.target.value })} /></label>
        <label className="field">New password<input type="password" autoComplete="new-password" minLength={8} required value={f.next} onChange={e => setF({ ...f, next: e.target.value })} /></label>
        <label className="field">Confirm new password<input type="password" autoComplete="new-password" minLength={8} required value={f.confirm} onChange={e => setF({ ...f, confirm: e.target.value })} /></label>
        <button className="btn" type="submit">Update password</button>
        <Msg m={msg} />
      </form>
    </div>
  )
}

type Mate = { id: string; role: string; email: string; name: string; last_sign_in: string | null; you: boolean }

function Team() {
  const { member } = useAuth()
  const [list, setList] = useState<Mate[] | null>(null)
  const [msg, setMsg] = useState<M>(null)
  const load = () => api<Mate[]>('/api/team').then(setList).catch(e => setMsg({ ok: false, text: e.message }))
  useEffect(() => { if (member?.role === 'owner') load() }, [member])
  if (member?.role !== 'owner') return null
  const act = async (p: Promise<unknown>, text: string) => {
    try { await p; setMsg({ ok: true, text }); load() } catch (e) { setMsg({ ok: false, text: (e as Error).message }) }
  }
  const pend = list?.filter(m => m.role === 'pending').length ?? 0
  return (
    <div className="card wide">
      <div className="card-head"><h2>Team</h2>{pend > 0 && <span className="badge on">{pend} awaiting approval</span>}</div>
      <ul className="team">
        {(list ?? []).map(m => (
          <li key={m.id}>
            <div className="avatar">{(m.name || '?').slice(0, 1).toUpperCase()}</div>
            <div className="t-who"><b>{m.name}{m.you ? ' (you)' : ''}</b>
              <span>{m.email} · {m.last_sign_in ? 'last sign-in ' + new Date(m.last_sign_in).toLocaleDateString() : 'never signed in'}</span></div>
            <span className={'role ' + m.role}>{m.role === 'pending' ? 'Pending' : m.role === 'owner' ? 'Owner' : 'Staff'}</span>
            {!m.you && <div className="t-act">
              {m.role === 'pending' && <button className="btn btn-sm" onClick={() => act(api(`/api/team/${m.id}`, { method: 'PATCH', body: { role: 'staff' } }), `${m.name} approved`)}>Approve</button>}
              {m.role === 'staff' && <button className="btn btn-sm btn-ghost" onClick={() => act(api(`/api/team/${m.id}`, { method: 'PATCH', body: { role: 'owner' } }), `${m.name} is now an owner`)}>Make owner</button>}
              <button className="btn btn-sm btn-ghost" onClick={() => { if (confirm(`Remove ${m.email}? Their account will be deleted.`)) act(api(`/api/team/${m.id}`, { method: 'DELETE' }), `${m.name} removed`) }}>
                {m.role === 'pending' ? 'Decline' : 'Remove'}</button>
            </div>}
          </li>
        ))}
        {list && !list.length && <li className="muted">No members</li>}
      </ul>
      <Msg m={msg} />
    </div>
  )
}

export default function Settings() {
  return <section className="page"><div className="grid g-3"><Tariff /><Simulation /><Account /><Team /></div></section>
}
