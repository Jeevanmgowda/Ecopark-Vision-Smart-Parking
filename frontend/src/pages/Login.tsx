import { useState, type FormEvent } from 'react'
import { Navigate } from 'react-router-dom'
import { useAuth } from '../lib/auth'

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

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setErr('')
    if (mode === 'up') {
      if (password.length < 8) return setErr('Use at least 8 characters for the password.')
      if (password !== confirm) return setErr('Passwords do not match.')
    }
    setBusy(true)
    const m = mode === 'in' ? await signIn(email.trim(), password) : (await signUp(name.trim(), email.trim(), password)).error
    setBusy(false)
    if (m) setErr(m)
  }
  const swap = (m: 'in' | 'up') => { setMode(m); setErr(''); setPassword(''); setConfirm('') }

  return (
    <div className="login">
      <section className="login-hero">
        <div className="brand"><div className="mark">P</div>EcoPark Vision</div>
        <div>
          <h1>City Centre Car Park</h1>
          <p>Operator console</p>
          <div className="hero-bays" aria-hidden="true">
            {'oofooofofo'.split('').map((c, i) => <i key={i} className={c} />)}
          </div>
        </div>
        <div className="foot">© EcoPark Vision</div>
      </section>
      <section className="login-panel">
        {pending ? (
          <div className="login-box">
            <h2>Awaiting approval</h2>
            <p className="sub">Your account was created. The site owner needs to approve it before you can open the console.</p>
            <button onClick={refreshSite}>Check again</button>
            <button className="link-btn" onClick={signOut}>Sign out</button>
          </div>
        ) : (
          <form onSubmit={submit} className="login-box">
            <div className="auth-tabs" role="tablist">
              <button type="button" role="tab" aria-selected={mode === 'in'} className={mode === 'in' ? 'on' : ''} onClick={() => swap('in')}>Sign in</button>
              <button type="button" role="tab" aria-selected={mode === 'up'} className={mode === 'up' ? 'on' : ''} onClick={() => swap('up')}>Create account</button>
            </div>
            <h2>{mode === 'in' ? 'Welcome back' : 'Create your account'}</h2>
            <p className="sub">{mode === 'in' ? 'Sign in to the operator console.' : 'The first account becomes the site owner. Later accounts need the owner\'s approval.'}</p>
            {err && <div className="login-err" role="alert">{err}</div>}
            {mode === 'up' && <>
              <label htmlFor="nm">Full name</label>
              <input id="nm" autoComplete="name" required value={name} onChange={e => setName(e.target.value)} />
            </>}
            <label htmlFor="em">Email</label>
            <input id="em" type="email" autoComplete="username" required autoFocus value={email} onChange={e => setEmail(e.target.value)} />
            <label htmlFor="pw">Password</label>
            <input id="pw" type="password" autoComplete={mode === 'in' ? 'current-password' : 'new-password'} required
              minLength={mode === 'up' ? 8 : undefined} value={password} onChange={e => setPassword(e.target.value)} />
            {mode === 'up' && <>
              <label htmlFor="pw2">Confirm password</label>
              <input id="pw2" type="password" autoComplete="new-password" required value={confirm} onChange={e => setConfirm(e.target.value)} />
            </>}
            <button type="submit" disabled={busy}>
              {busy ? (mode === 'in' ? 'Signing in…' : 'Creating account…') : (mode === 'in' ? 'Sign in' : 'Create account')}
            </button>
            <p className="switch">{mode === 'in'
              ? <>New here? <button type="button" className="link-btn" onClick={() => swap('up')}>Create an account</button></>
              : <>Already have an account? <button type="button" className="link-btn" onClick={() => swap('in')}>Sign in</button></>}</p>
          </form>
        )}
      </section>
    </div>
  )
}
