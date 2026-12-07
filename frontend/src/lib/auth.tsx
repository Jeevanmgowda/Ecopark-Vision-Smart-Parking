import type { Session } from '@supabase/supabase-js'
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { SITE_CODE, supabase } from './supabase'

export interface Site {
  id: string; code: string; name: string; address: string | null; camera: string | null; tariff: Record<string, any>
}
export interface Member { role: 'owner' | 'staff'; site: Site; name: string; email: string }

interface AuthState {
  session: Session | null
  member: Member | null
  pending: boolean
  loading: boolean
  signIn: (email: string, password: string) => Promise<string | null>
  signUp: (name: string, email: string, password: string) => Promise<{ error?: string; role?: string }>
  signOut: () => Promise<void>
  refreshSite: () => Promise<void>
}

const Ctx = createContext<AuthState>(null as unknown as AuthState)
export const useAuth = () => useContext(Ctx)

type Lookup = { member: Member | null; pending: boolean }

async function loadMember(session: Session): Promise<Lookup> {
  // own membership row is always readable; the site itself only once approved
  const { data: own } = await supabase.from('site_members').select('role').eq('user_id', session.user.id)
  if (own?.length && own.every(r => r.role === 'pending')) return { member: null, pending: true }
  const { data, error } = await supabase
    .from('site_members')
    .select('role, sites!inner(id, code, name, address, camera, tariff)')
    .eq('user_id', session.user.id)
    .eq('sites.code', SITE_CODE)
    .maybeSingle()
  if (error || !data) return { member: null, pending: false }
  const meta = session.user.user_metadata || {}
  return {
    pending: false,
    member: {
      role: data.role as Member['role'],
      site: data.sites as unknown as Site,
      name: meta.full_name || session.user.email || 'User',
      email: session.user.email || '',
    },
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [member, setMember] = useState<Member | null>(null)
  const [pending, setPending] = useState(false)
  const [loading, setLoading] = useState(true)

  const apply = (l: Lookup) => { setMember(l.member); setPending(l.pending) }

  useEffect(() => {
    supabase.auth.getSession().then(async ({ data }) => {
      setSession(data.session)
      if (data.session) apply(await loadMember(data.session))
      setLoading(false)
    })
    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      setSession(s)
      if (event === 'SIGNED_OUT') apply({ member: null, pending: false })
    })
    return () => sub.subscription.unsubscribe()
  }, [])

  const signIn = async (email: string, password: string) => {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password })
    if (error || !data.session) return 'Incorrect email or password.'
    const l = await loadMember(data.session)
    if (!l.member && !l.pending) {
      await supabase.auth.signOut()
      return 'This account has no access to this site.'
    }
    setSession(data.session)
    apply(l)
    return null
  }

  const signUp = async (name: string, email: string, password: string) => {
    const r = await fetch('/api/register', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, email, password }),
    })
    const d = await r.json().catch(() => ({}))
    if (!r.ok) return { error: d.detail || 'Could not create the account.' }
    const err = await signIn(email, password)
    return err ? { error: err } : { role: d.role }
  }

  const signOut = async () => {
    await supabase.auth.signOut()
    apply({ member: null, pending: false })
  }

  const refreshSite = async () => {
    if (session) apply(await loadMember(session))
  }

  return <Ctx.Provider value={{ session, member, pending, loading, signIn, signUp, signOut, refreshSite }}>{children}</Ctx.Provider>
}
