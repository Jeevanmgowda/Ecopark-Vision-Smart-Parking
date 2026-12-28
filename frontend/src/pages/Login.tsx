import { useState, type FormEvent } from 'react'
import { Navigate } from 'react-router-dom'
import { CircleAlert } from 'lucide-react'
import { useAuth } from '../lib/auth'
import { SecretInput } from '../ui/Bits'
import { Button } from '../ui/Button'
import { Brand } from '../ui/Logo'

/** A row of marked bays, some taken: the thing this console watches. */
function Plan() {
  return (
    <svg className="login-plan" viewBox="0 0 460 150" aria-hidden="true" fill="none">
      {'0110100'.split('').map((taken, i) => (
        <g key={i} transform={`translate(${6 + i * 64} 4)`}>
          <path d="M0 104V0M64 104V0" stroke="#fff" strokeWidth="3" />
          {taken === '1' && <><rect x="13" y="14" width="38" height="76" rx="11" fill="#0b6b51" /><rect x="18" y="32" width="28" height="13" rx="4" fill="#9fd8c1" /><rect x="18" y="70" width="28" height="9" rx="4" fill="#9fd8c1" /></>}
        </g>
      ))}
      <path d="M6 138H440m-12-9 12 9-12 9" stroke="#7ff0c0" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export default function Login() {
  const { member, pending, signIn, signUp, signOut, refreshSite } = useAuth()
  const [mode, setMode] = useState<'in' | 'up'>('in')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  if (member) return <Navigate to="/" replace />

  const up = mode === 'up'
  const short = up && password.length > 0 && password.length < 8
  const differs = up && confirm.length > 0 && confirm !== password
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    setErr('')
    if (up) {
      if (password.length < 8) return setErr('Use at least 8 characters for the password.')
      if (password !== confirm) return setErr('Passwords do not match.')
    }
    setBusy(true)
    try {
      const m = up ? (await signUp(name.trim(), email.trim(), password)).error : await signIn(email.trim(), password)
      if (m) setErr(m)
    } catch {
      setErr('The server did not answer. Check your connection and try again.')
    }
    setBusy(false)
  }
  const swap = (m: 'in' | 'up') => { setMode(m); setErr(''); setPassword(''); setConfirm('') }

  return (
    <div className="login">
      <section className="login-hero">
        <Brand />
        <div>
          <h1>Know every bay, all day.</h1>
          <p>The operator console for live occupancy, camera detection, revenue and emissions.</p>
        </div>
        <Plan />
      </section>
      <main className="login-panel">
        <div className="login-box">
          <Brand />
          {pending ? (
            <div className="stack">
              <h2>Awaiting approval</h2>
              <p className="lede">Your account was created. The site owner needs to approve it before you can open the console.</p>
              <Button onClick={refreshSite}>Check again</Button>
              <Button variant="plain" onClick={signOut}>Sign out</Button>
            </div>
          ) : (
            <form onSubmit={submit} className="stack">
              <div className="seg-group fill" role="tablist" aria-label="Account">
                <button type="button" role="tab" aria-selected={!up} className={'seg' + (up ? '' : ' active')} onClick={() => swap('in')}>Sign in</button>
                <button type="button" role="tab" aria-selected={up} className={'seg' + (up ? ' active' : '')} onClick={() => swap('up')}>Create account</button>
              </div>
              <div>
                <h2>{up ? 'Create your account' : 'Welcome back'}</h2>
                <p className="muted">{up ? 'The first account becomes the site owner. Later accounts need the owner’s approval.' : 'Sign in to the operator console.'}</p>
              </div>
              {err && <div className="notice bad" role="alert"><CircleAlert aria-hidden="true" /><span className="grow">{err}</span></div>}
              {up && <div className="field">
                <label htmlFor="nm">Full name</label>
                <input id="nm" className="input" autoComplete="name" required value={name} onChange={e => setName(e.target.value)} />
              </div>}
              <div className="field">
                <label htmlFor="em">Email</label>
                <input id="em" className="input" type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="pw">Password</label>
                <SecretInput id="pw" autoComplete={up ? 'new-password' : 'current-password'} required minLength={up ? 8 : undefined}
                  aria-invalid={short || undefined} aria-describedby={up ? 'pw-hint' : undefined} value={password} onChange={e => setPassword(e.target.value)} />
                {up && <small id="pw-hint" className={short ? 'msg err' : 'muted'}>At least 8 characters.</small>}
              </div>
              {up && <div className="field">
                <label htmlFor="pw2">Confirm password</label>
                <SecretInput id="pw2" autoComplete="new-password" required aria-invalid={differs || undefined} aria-describedby="pw2-hint"
                  value={confirm} onChange={e => setConfirm(e.target.value)} />
                <small id="pw2-hint" className="msg err" role="status">{differs ? 'Passwords do not match yet.' : ''}</small>
              </div>}
              <Button type="submit" className="btn-lg" busy={busy}>
                {busy ? (up ? 'Creating account…' : 'Signing in…') : up ? 'Create account' : 'Sign in'}
              </Button>
              <p className="center">{up
                ? <>Already have an account? <button type="button" className="link-btn" onClick={() => swap('in')}>Sign in</button></>
                : <>New here? <button type="button" className="link-btn" onClick={() => swap('up')}>Create an account</button></>}</p>
            </form>
          )}
        </div>
      </main>
    </div>
  )
}
