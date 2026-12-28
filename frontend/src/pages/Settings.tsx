import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { BellRing, CircleGauge, History, Palette, UserRound, UsersRound, type LucideIcon } from 'lucide-react'
import { Msg, Slider } from '../components/Widgets'
import { api } from '../lib/api'
import { useAuth } from '../lib/auth'
import { hhmm } from '../lib/format'
import { useLive } from '../lib/live'
import { supabase } from '../lib/supabase'
import { SecretInput } from '../ui/Bits'
import { ThemeSwitcher } from '../ui/ThemeSwitcher'
import { ask, toast } from '../ui/messages'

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
    <div className="card stack">
      <div className="section-head"><h2>Tariff</h2>{!owner && <span className="muted">view only</span>}</div>
      <form className="stack" onSubmit={save}>
        {TKEYS.map(([k, label, cur]) => (
          <label className="field" key={k}><span>{label}{cur ? ` (${sym})` : ''}</span>
            <input className="input" type="number" inputMode="numeric" min={0} step={1} disabled={!owner} value={t[k] ?? ''} onChange={e => setT({ ...t, [k]: +e.target.value })} /></label>
        ))}
        {owner && <button className="btn" type="submit">Save tariff</button>}
        <Msg m={msg} />
      </form>
    </div>
  )
}

function Simulation() {
  const { state: st, cameraId } = useLive()
  const { member } = useAuth()
  if (!st?.sim || member?.role !== 'owner') return null
  const cameraQuery = cameraId ? `?camera_id=${encodeURIComponent(cameraId)}` : ''
  const control = (b: object) => api(`/api/control${cameraQuery}`, { body: b }).catch(e => toast((e as Error).message, true))
  return (
    <div className="card stack">
      <div className="section-head"><h2>Demo simulation</h2><span className="muted">{st.clock}</span></div>
      <Slider label="Traffic demand" min={0.2} max={3} step={0.1} value={st.sim.arrival_multiplier} show={v => v.toFixed(1) + '×'}
        commit={v => control({ arrival_multiplier: v })} />
      <Slider label="Time speed" min={5} max={120} step={5} value={st.sim.seconds_per_frame} show={v => v + ' s/frame'}
        commit={v => control({ seconds_per_frame: v })} />
      <Slider label="Lighting" min={-1} max={23.5} step={0.5} value={st.sim.hour_override ?? -1} show={v => v < 0 ? 'Auto' : hhmm(v)}
        commit={v => control({ hour_override: v < 0 ? 'auto' : v })} />
      <div className="row wrap">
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
    <div className="card stack">
      <div className="section-head"><h2>Account</h2><span className="muted">{member?.email}</span></div>
      <form className="stack" onSubmit={submit}>
        <label className="field">Current password<SecretInput autoComplete="current-password" required value={f.current} onChange={e => setF({ ...f, current: e.target.value })} /></label>
        <label className="field">New password<SecretInput autoComplete="new-password" minLength={8} required value={f.next} onChange={e => setF({ ...f, next: e.target.value })} /></label>
        <label className="field">Confirm new password<SecretInput autoComplete="new-password" minLength={8} required value={f.confirm} onChange={e => setF({ ...f, confirm: e.target.value })} /></label>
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
    <div className="card stack">
      <div className="section-head"><h2>Team</h2>{pend > 0 && <span className="badge held">{pend} awaiting approval</span>}</div>
      <ul className="team">
        {(list ?? []).map(m => (
          <li key={m.id}>
            <div className="avatar" aria-hidden="true">{(m.name || '?').slice(0, 1).toUpperCase()}</div>
            <div className="who"><b>{m.name}{m.you ? ' (you)' : ''}</b>
              <small>{m.email}, {m.last_sign_in ? 'last sign-in ' + new Date(m.last_sign_in).toLocaleDateString() : 'never signed in'}</small></div>
            <span className={'badge ' + (m.role === 'pending' ? 'held' : m.role === 'owner' ? 'info' : '')}>{m.role === 'pending' ? 'Pending' : m.role === 'owner' ? 'Owner' : 'Staff'}</span>
            {!m.you && <div className="row wrap">
              {m.role === 'pending' && <button className="btn" onClick={() => act(api(`/api/team/${m.id}`, { method: 'PATCH', body: { role: 'staff' } }), `${m.name} approved`)}>Approve</button>}
              {m.role === 'staff' && <button className="btn btn-ghost" onClick={() => act(api(`/api/team/${m.id}`, { method: 'PATCH', body: { role: 'owner' } }), `${m.name} is now an owner`)}>Make owner</button>}
              <button className="btn btn-ghost" onClick={async () => { if (await ask({ title: 'Remove this person?', body: `${m.email} loses access and the account is deleted.`, action: 'Remove', danger: true })) act(api(`/api/team/${m.id}`, { method: 'DELETE' }), `${m.name} removed`) }}>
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

function Cameras() {
  const { member } = useAuth()
  const { cameras, cameraId, setCameraId, refreshCameras } = useLive()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<M>(null)
  if (member?.role !== 'owner') return null
  const add = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setMsg(null)
    try {
      const cam = await api<{ id: string }>('/api/cameras', { body: { name: name.trim(), source_spec: { kind: 'sim' }, active: true } })
      await refreshCameras(); setCameraId(cam.id); setName(''); setMsg({ ok: true, text: 'Camera added' })
    } catch (err) { setMsg({ ok: false, text: (err as Error).message }) }
    setBusy(false)
  }
  const remove = async (id: string) => {
    try { await api(`/api/cameras/${id}`, { method: 'DELETE' }); await refreshCameras(); setMsg({ ok: true, text: 'Camera removed' }) }
    catch (err) { setMsg({ ok: false, text: (err as Error).message }) }
  }
  return <div className="card stack">
    <div className="section-head"><h2>Cameras</h2><span className="muted">{cameras.length} configured</span></div>
    <ul className="team">{cameras.map(c => <li key={c.id}>
      <div className="who"><b>{c.name}</b><small>{c.status}</small></div>
      {cameraId !== c.id && <button className="btn btn-ghost" onClick={() => setCameraId(c.id)}>Select</button>}
      {cameras.length > 1 && <button className="btn btn-ghost" onClick={async () => { if (await ask({ title: 'Remove this camera?', body: `${c.name} stops being processed. You can add it again later.`, action: 'Remove', danger: true })) remove(c.id) }}>Remove</button>}
    </li>)}</ul>
    <form className="dates" onSubmit={add}>
      <label className="field">New camera name<input className="input" required maxLength={80} value={name} onChange={e => setName(e.target.value)} /></label>
      <button className="btn" disabled={busy || !name.trim()}>{busy ? 'Adding…' : 'Add demo camera'}</button>
    </form>
    <Msg m={msg} />
  </div>
}

type Alert = { id: number; kind: string; level: string; message: string; acknowledged: boolean }
const PREFS = [['lot_full', 'Lot full'], ['camera_offline', 'Camera offline'], ['low_accuracy', 'Low detection accuracy'], ['email_enabled', 'Email notifications']] as const

function AlertCentre() {
  const { member } = useAuth()
  const owner = member?.role === 'owner'
  const [alerts, setAlerts] = useState<Alert[] | null>(null)
  const [prefs, setPrefs] = useState<Record<string, boolean>>({ lot_full: true, camera_offline: true, low_accuracy: true, email_enabled: false })
  const [msg, setMsg] = useState<M>(null)
  const load = useCallback(() => {
    api<Alert[]>('/api/alerts').then(setAlerts).catch(e => setMsg({ ok: false, text: (e as Error).message }))
    api<typeof prefs>('/api/alerts/prefs').then(p => setPrefs(v => ({ ...v, ...p }))).catch(() => {})
  }, [])
  useEffect(() => { load() }, [load])
  const savePref = async (key: string, value: boolean) => {
    const next = { ...prefs, [key]: value }
    setPrefs(next)
    try { await api('/api/alerts/prefs', { method: 'PUT', body: { [key]: value } }); setMsg({ ok: true, text: 'Alert preferences saved' }) }
    catch (e) { setPrefs(prefs); setMsg({ ok: false, text: (e as Error).message }) }
  }
  const acknowledge = async (id: number) => {
    try { await api(`/api/alerts/${id}/ack`, { method: 'POST', body: {} }); setAlerts(a => a && a.map(x => x.id === id ? { ...x, acknowledged: true } : x)) }
    catch (e) { setMsg({ ok: false, text: (e as Error).message }) }
  }
  return (
    <div className="card stack">
      <div className="section-head"><h2>Alerts</h2><button className="btn btn-ghost" onClick={load}>Refresh</button></div>
      {owner && <div>
        {PREFS.map(([k, label]) => <label className="check" key={k}>
          <input type="checkbox" checked={!!prefs[k]} onChange={e => savePref(k, e.target.checked)} />{label}
        </label>)}
      </div>}
      <Msg m={msg} />
      <ul className="alerts">{alerts?.length ? alerts.map(a => <li key={a.id} className={a.acknowledged ? '' : a.level}>
        <span><b>{a.kind.replaceAll('_', ' ')}</b>: {a.message}</span>
        {!a.acknowledged && owner && <button className="btn btn-ghost" onClick={() => acknowledge(a.id)}>Acknowledge</button>}
        {a.acknowledged && <span className="muted">Acknowledged</span>}
      </li>) : <li><span>{alerts ? 'No recorded alerts' : 'Loading alerts…'}</span></li>}</ul>
    </div>
  )
}

type Audit = { id: number; action: string; actor_email?: string; detail?: Record<string, unknown>; created_at: string }
function OwnerActivity() {
  const [audit, setAudit] = useState<Audit[] | null>(null)
  const [msg, setMsg] = useState<M>(null)
  useEffect(() => { api<Audit[]>('/api/audit_logs').then(setAudit).catch(e => setMsg({ ok: false, text: (e as Error).message })) }, [])
  return (
    <div className="card stack">
      <div className="section-head"><h2>Owner activity</h2></div>
      {msg && <Msg m={msg} />}
      <div className="table-wrap" tabIndex={0}><table className="tbl records">
        <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Details</th></tr></thead>
        <tbody>{audit?.map(a => <tr key={a.id}><td>{a.created_at ? new Date(a.created_at).toLocaleString() : '–'}</td><td>{a.actor_email || 'Owner'}</td>
          <td>{a.action}</td><td>{Object.entries(a.detail || {}).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(', ')}</td></tr>)}
          {audit && !audit.length && <tr><td colSpan={4} className="muted">No recorded owner changes</td></tr>}</tbody>
      </table></div>
    </div>
  )
}

const SECTIONS: [id: string, name: string, icon: LucideIcon, owner?: boolean][] = [
  ['operations', 'Operations', CircleGauge], ['alerts', 'Alerts', BellRing], ['team', 'Team', UsersRound, true],
  ['activity', 'Owner activity', History, true], ['account', 'Account', UserRound], ['appearance', 'Appearance', Palette],
]

/** On phones the sections scroll sideways, so bring the open one into view. */
const reveal = (el: HTMLElement | null) => el?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })

export default function Settings() {
  const { member } = useAuth()
  const [params, setParams] = useSearchParams()
  const allowed = SECTIONS.filter(([, , , owner]) => !owner || member?.role === 'owner')
  const section = (allowed.find(([id]) => id === params.get('section')) ?? allowed[0])[0]
  return (
    <div className="settings">
      <nav className="tabs" aria-label="Settings sections">
        {allowed.map(([id, name, Icon]) => (
          <button key={id} type="button" aria-current={id === section ? 'true' : undefined} ref={id === section ? reveal : undefined} onClick={() => setParams({ section: id }, { replace: true })}>
            <Icon aria-hidden="true" />{name}
          </button>
        ))}
      </nav>
      <div className="stack">
        {section === 'operations' && <><Tariff /><Cameras /><Simulation /></>}
        {section === 'alerts' && <AlertCentre />}
        {section === 'team' && <Team />}
        {section === 'activity' && <OwnerActivity />}
        {section === 'account' && <Account />}
        {section === 'appearance' && <div className="card stack"><h2>Appearance</h2><p className="muted">This choice applies to this browser only.</p><ThemeSwitcher /></div>}
      </div>
    </div>
  )
}
