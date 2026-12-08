import { supabase } from './supabase'

export async function token(): Promise<string> {
  const { data } = await supabase.auth.getSession()
  return data.session?.access_token ?? ''
}

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const t = await token()
  const r = await fetch(path, {
    method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
    headers: { Authorization: `Bearer ${t}`, ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  })
  const data = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(data.detail || data.message || `Request failed (${r.status})`)
  return data as T
}

export function upload(file: File, onProgress: (p: number) => void, query = ''): Promise<any> {
  return token().then(t => new Promise((resolve, reject) => {
    const fd = new FormData()
    fd.append('video', file)
    const x = new XMLHttpRequest()
    x.upload.onprogress = e => { if (e.lengthComputable) onProgress(e.loaded / e.total) }
    x.onload = () => {
      try {
        const d = JSON.parse(x.responseText)
        x.status < 400 ? resolve(d) : reject(new Error(d.detail || 'Upload failed'))
      } catch { reject(new Error('Upload failed')) }
    }
    x.onerror = () => reject(new Error('Upload failed'))
    x.open('POST', `/api/upload${query}`)
    x.setRequestHeader('Authorization', `Bearer ${t}`)
    x.send(fd)
  }))
}
