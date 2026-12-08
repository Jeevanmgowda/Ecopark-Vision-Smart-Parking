import { useEffect, useState } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { useAuth } from '../lib/auth'
import { useLive } from '../lib/live'
import Icon from './Icon'

export const NAV = [
  { to: '/', label: 'Overview', icon: 'grid' },
  { to: '/live', label: 'Live view', icon: 'cam' },
  { to: '/analytics', label: 'Analytics', icon: 'chart' },
  { to: '/sustainability', label: 'Sustainability', icon: 'leaf' },
  { to: '/models', label: 'Detection models', icon: 'cpu' },
  { to: '/reports', label: 'Reports', icon: 'file' },
  { to: '/settings', label: 'Settings', icon: 'cog' },
]

function Clock() {
  const [now, setNow] = useState(new Date())
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(t) }, [])
  return <span className="clock">{now.toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
}

export default function Layout() {
  const { member, signOut } = useAuth()
  const { state, conn, cameras, cameraId, setCameraId, includeDemo, setIncludeDemo } = useLive()
  const loc = useLocation()
  const [dark, setDark] = useState(() => localStorage.getItem('parksense-theme') === 'dark')
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    localStorage.setItem('parksense-theme', dark ? 'dark' : 'light')
  }, [dark])
  const page = NAV.find(n => n.to === loc.pathname) ?? NAV[0]
  useEffect(() => { document.title = `${page.label} · ${member?.site.name ?? 'ParkSense AI'}` }, [page, member])
  const running = state?.status === 'running' && state.source
  const pill = conn === 'offline' ? ['bad', 'Offline'] : !running ? ['', 'Starting'] : state.paused ? ['', 'Paused'] : ['ok', 'Live']
  const site = member!.site
  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="sb-brand"><div className="mark">P</div><div><b>ParkSense</b><span>AI</span></div></div>
        <div className="sb-site"><span className="sb-label">Site</span><b>{site.name}</b><span>{site.code} · {site.address}</span></div>
        <nav className="sb-nav">
          {NAV.map(n => <NavLink key={n.to} to={n.to} end title={n.label}><Icon name={n.icon} size={17} />{n.label}</NavLink>)}
        </nav>
        <div className="sb-user">
          <div className="avatar">{member!.name.slice(0, 1).toUpperCase()}</div>
          <div className="who"><b>{member!.name}</b><span>{member!.role === 'owner' ? 'Owner' : 'Staff'} · {member!.email}</span></div>
          <button className="icon-btn" title="Sign out" aria-label="Sign out" onClick={signOut}><Icon name="out" /></button>
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <div>
            <h1>{page.label}</h1>
            <span className="crumb">{running ? `${state.source.name} · ${state.clock}` : '—'}</span>
          </div>
          <div className="top-right">
            <button className="btn btn-ghost btn-sm theme-toggle" onClick={() => setDark(v => !v)} aria-pressed={dark}>
              {dark ? 'Light mode' : 'Dark mode'}
            </button>
            {cameras.length > 1 && (
              <select aria-label="Select camera" value={cameraId ?? ''} onChange={e => setCameraId(e.target.value)}
                className="btn btn-ghost btn-sm">
                {cameras.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            )}
            <label className="chk-inline" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
              <input type="checkbox" checked={includeDemo} onChange={e => setIncludeDemo(e.target.checked)} />
              Include demo data
            </label>
            <span className={'live-pill ' + pill[0]}><i className="dot" />{pill[1]}</span>
            <Clock />
          </div>
        </header>
        {running && state.status_msg?.startsWith('Error') && <div className="banner">{state.status_msg}</div>}
        <Outlet />
      </div>
    </div>
  )
}
