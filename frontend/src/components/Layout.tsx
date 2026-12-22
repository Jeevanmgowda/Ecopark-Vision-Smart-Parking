import { useEffect, useState } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { Camera, ChartNoAxesCombined, Cpu, FileDown, LayoutDashboard, Leaf, LogOut, Menu, PanelLeftClose, PanelLeftOpen, Settings2, UserRound, WifiOff, type LucideIcon } from 'lucide-react'
import { useAuth } from '../lib/auth'
import { useLive } from '../lib/live'
import { Dialog } from '../ui/Dialog'
import { Mark } from '../ui/Logo'
import { ThemeSwitcher, ThemeToggle } from '../ui/ThemeSwitcher'

type Item = [to: string, label: string, icon: LucideIcon]
const GROUPS: [string, Item[]][] = [
  ['Monitor', [['/', 'Overview', LayoutDashboard], ['/live', 'Live view', Camera]]],
  ['Analyse', [['/analytics', 'Analytics', ChartNoAxesCombined], ['/sustainability', 'Sustainability', Leaf],
    ['/models', 'Detection models', Cpu], ['/reports', 'Reports', FileDown]]],
  ['Manage', [['/settings', 'Settings', Settings2]]],
]
const ITEMS = GROUPS.flatMap(([, items]) => items)

function Clock() {
  const [now, setNow] = useState(new Date())
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(t) }, [])
  return <time>{now.toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' })}</time>
}

function Nav({ go }: { go?: () => void }) {
  return (
    <nav className="sidenav" aria-label="Console">
      {GROUPS.map(([title, items]) => (
        <div key={title}>
          <h2>{title}</h2>
          {items.map(([to, label, Icon]) =>
            <NavLink key={to} to={to} end title={label} onClick={go}><Icon aria-hidden="true" /><span>{label}</span></NavLink>)}
        </div>
      ))}
    </nav>
  )
}

export default function Layout() {
  const { member, signOut } = useAuth()
  const { state, conn, cameras, cameraId, setCameraId, includeDemo, setIncludeDemo } = useLive()
  const loc = useLocation()
  const [menu, setMenu] = useState(false)
  const [account, setAccount] = useState(false)
  const [slim, setSlim] = useState(() => localStorage.getItem('sidebar') === 'slim')
  const title = (ITEMS.find(([to]) => to === loc.pathname) ?? ITEMS[0])[1]
  const site = member!.site
  useEffect(() => { document.title = `${title} · ${site.name}` }, [title, site.name])
  useEffect(() => { window.scrollTo({ top: 0 }) }, [loc.pathname])
  const running = state?.status === 'running' && state.source
  const collapse = () => { localStorage.setItem('sidebar', slim ? 'full' : 'slim'); setSlim(!slim) }
  const where = <div className="site-block"><b>{site.name}</b><span>{[site.code, site.address].filter(Boolean).join(', ')}</span></div>
  return (
    <div className={'admin' + (slim ? ' slim' : '')}>
      <aside className="sidebar">
        <NavLink to="/" className="brand" aria-label="EcoPark Vision overview"><Mark /><span className="brand-name">EcoPark Vision</span></NavLink>
        {where}
        <Nav />
        <button type="button" className="btn btn-plain collapse" onClick={collapse} title={slim ? 'Expand' : 'Collapse'}
          aria-label={slim ? 'Expand the sidebar' : 'Collapse the sidebar'}>
          {slim ? <PanelLeftOpen /> : <PanelLeftClose />}<span>Collapse</span>
        </button>
      </aside>
      {menu && <Dialog kind="drawer" title="Menu" close={() => setMenu(false)}><div className="stack">{where}<Nav go={() => setMenu(false)} /></div></Dialog>}
      {account && (
        <Dialog title="Your account" close={() => setAccount(false)}>
          <div className="stack">
            <div className="person">
              <span className="avatar" aria-hidden="true">{member!.name.slice(0, 1).toUpperCase()}</span>
              <div><strong>{member!.name}</strong><small>{member!.email}, {member!.role === 'owner' ? 'owner' : 'staff'}</small></div>
            </div>
            <ThemeSwitcher />
            <NavLink to="/settings?section=account" className="btn btn-ghost" onClick={() => setAccount(false)}>Change password</NavLink>
            <button type="button" className="btn btn-danger" onClick={signOut}><LogOut />Sign out</button>
          </div>
        </Dialog>
      )}
      <div className="workspace">
        <header className="topbar">
          <div className="topbar-in">
            <div className="page-title">
              <button type="button" className="btn btn-plain btn-icon burger" aria-label="Open the menu" onClick={() => setMenu(true)}><Menu /></button>
              <h1>{title}</h1>
            </div>
            <div className="topbar-end">
              {conn === 'offline' ? <span className="conn lost"><WifiOff aria-hidden="true" />Offline</span>
                : <span className={'conn' + (running && !state.paused ? '' : ' stale')}><i aria-hidden="true" />
                  {!running ? 'Starting' : state.paused ? 'Paused' : 'Live'}<Clock /></span>}
              <ThemeToggle />
              <button type="button" className="btn btn-ghost account-btn" aria-label="Your account" onClick={() => setAccount(true)}>
                <UserRound aria-hidden="true" /><span>{member!.name}</span></button>
            </div>
          </div>
        </header>
        <main className="page stack">
          <div className="scope between">
            <span>{running ? `${state.source.name}, ${state.clock}` : 'Waiting for the camera'}</span>
            <div className="row wrap">
              {cameras.length > 1 && (
                <select aria-label="Select camera" className="select" value={cameraId ?? ''} onChange={e => setCameraId(e.target.value)}>
                  {cameras.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              )}
              <label className="check"><input type="checkbox" checked={includeDemo} onChange={e => setIncludeDemo(e.target.checked)} />Include demo data</label>
            </div>
          </div>
          {conn === 'offline' && running && <p className="notice bad" role="alert"><WifiOff aria-hidden="true" />Connection lost. The figures below are the last ones received.</p>}
          {running && state.status_msg?.startsWith('Error') && <p className="notice bad" role="alert">{state.status_msg}</p>}
          <Outlet />
        </main>
      </div>
    </div>
  )
}
