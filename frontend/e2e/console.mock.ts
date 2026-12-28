import type { Page } from '@playwright/test'

/* Stands in for Supabase and the processing server, so the console can be tested without either. */
export const SUPABASE = 'http://supabase.test'
const hour = 3600e3
const token = ['{"alg":"HS256"}', JSON.stringify({ sub: 'u1', exp: 4102444800 }), 'x'].map(s => Buffer.from(s).toString('base64url')).join('.')
const user = { id: 'u1', aud: 'authenticated', email: 'operator@example.com', user_metadata: { full_name: 'Test Operator' }, app_metadata: {}, created_at: '2026-01-01T00:00:00Z' }
const session = { access_token: token, refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: 4102444800, user }
const site = { id: 's1', code: 'CCP-01', name: 'Test Centre Car Park', address: '1 Test Street', camera: 'Entrance camera', tariff: { currency_symbol: '₹', first_hour: 40, per_additional_hour: 20, daily_max: 200, grace_minutes: 10 } }

export const liveState = (patch: Record<string, unknown> = {}) => {
  const slots = Array.from({ length: 24 }, (_, i) => ({
    id: 'S' + (i + 1), occupied: i % 3 === 0 || i > 18, type: i === 4 ? 'ev' : i === 5 ? 'accessible' : 'standard',
    probs: { ensemble: i % 3 ? .08 : .97, cnn: i % 3 ? .05 : .98, hog_svm: .4, threshold: .3 },
  }))
  const free = slots.filter(s => !s.occupied).length
  const acc = (accuracy: number) => ({ accuracy, precision: accuracy, recall: accuracy, tp: 420, fp: 9, tn: 611, fn: 14 })
  return {
    status: 'running', status_msg: '', paused: false, clock: '14:05', fps: 12, method: 'ensemble', layout_mode: 'manual', sensitivity: 1,
    source: { key: 'sim', kind: 'sim', name: 'Demo camera' }, methods_available: ['ensemble', 'cnn', 'hog_svm', 'threshold'],
    slots, total: slots.length, free, occupancy: 1 - free / slots.length, recommended: { index: 1 }, needs_layout: false,
    sign: { line1: `${free} FREE`, line2: 'Go to S2', status: '' }, alerts: [{ level: 'warning', text: 'Occupancy above 80% expected at 15:00' }],
    forecast: { 15: .55, 30: .62, 60: .71 },
    business: { tariff: site.tariff, revenue_today: 4820, revenue_accrued: 610, entries_today: 96, sessions_today: 81, parked_now: 15, avg_stay_min: 74, turnover: 3.4, peak_occupancy: .92, day: 'Mon 5 Jan', recent: [] },
    emissions: { co2_kg_saved: 12.4, co2_kg_unguided: 30, reduction_pct: 41, search_min_unguided: 310, search_min_guided: 120, cars: 96, turned_away_saved: 3, fuel_l_saved: 5.2, money_saved: 530, currency: '₹' },
    accuracy: { ensemble: acc(.978), cnn: acc(.969), hog_svm: acc(.941), threshold: acc(.882) },
    sim: { arrival_multiplier: 1, seconds_per_frame: 30, hour_override: null }, training: null,
    events: [{ clock: '14:01', kind: 'arrive', slot: 'S7', detail: 'Guided to S7' }, { clock: '13:58', kind: 'depart', slot: 'S2', detail: 'Stayed 1h 12m' }, { clock: '13:40', kind: 'turned_away', slot: null, detail: 'Lot full' }],
    ...patch,
  }
}

const at = (h: number) => new Date(Date.now() - h * hour).toISOString()
const tables: Record<string, unknown[]> = {
  site_members: [{ role: 'owner', sites: site }],
  occupancy_snapshots: Array.from({ length: 120 }, (_, i) => ({ id: 120 - i, recorded_at: at(i), source: 'sim', clock: `${String((38 - i % 24) % 24).padStart(2, '0')}:00`, x_hours: 120 - i, occupancy: .5 + .4 * Math.sin(i / 4), forecast30: .5 + .4 * Math.sin((i - 1) / 4), co2_unguided_kg: (120 - i) / 5, co2_guided_kg: (120 - i) / 9, revenue: (120 - i) * 40, accuracy: .97 })),
  parking_events: [],
  parking_sessions: Array.from({ length: 12 }, (_, i) => ({ id: i + 1, ended_at: at(i * 2), day_key: 'x', bay: 'S' + (i % 5 + 1), stay_min: 35 + i * 9, fee: 40 + i * 10 })),
  daily_stats: Array.from({ length: 14 }, (_, i) => ({ day: at((13 - i) * 24).slice(0, 10), revenue: 3000 + i * 170, sessions: 60 + i })),
  model_runs: [{ id: 1, created_at: at(40), is_active: true, report: { dataset: { total: 12000, test_groups: ['UFPR05'] }, models: Object.fromEntries([['ensemble', .978], ['cnn', .969], ['hog_svm', .941], ['threshold', .882]].map(([k, v]) => [k, { accuracy: v, precision: v, recall: v, f1: v, ms_per_slot: .4, per_group: { UFPR05: v }, per_weather: { sunny: v, rainy: .95 } }])) } }],
  emission_savings: [],
}
export const api: Record<string, unknown> = {
  '/api/cameras': [{ id: 'c1', name: 'Entrance camera', active: true, status: 'running' }, { id: 'c2', name: 'North deck', active: true, status: 'running' }],
  '/api/sources': { videos: ['morning.mp4'], pklot: { UFPR04: 3791 } },
  '/api/history': [], '/api/stream_ticket': { ticket: 't' }, '/api/control': { ok: true, message: 'Updated' }, '/api/source': { ok: true, message: 'Source changed' },
  '/api/layout': { slots: [{ id: 'S1', type: 'standard', poly: [[40, 40], [120, 40], [120, 160], [40, 160]] }], entrance: [20, 200] },
  '/api/team': [{ id: 'u1', role: 'owner', email: 'operator@example.com', name: 'Test Operator', last_sign_in: at(1), you: true }, { id: 'u2', role: 'pending', email: 'new.person@example.com', name: 'New Person', last_sign_in: null, you: false }],
  '/api/alerts': [{ id: 1, kind: 'lot_full', level: 'critical', message: 'The lot was full for 20 minutes', acknowledged: false }],
  '/api/alerts/prefs': { lot_full: true }, '/api/audit_logs': [{ id: 1, action: 'tariff.update', actor_email: 'operator@example.com', detail: { first_hour: 40 }, created_at: at(5) }],
  '/api/tariff': { ok: true }, '/api/reload_models': { ok: true }, '/api/retrain': { ok: true },
}
const frame = '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#39424f"/><path d="M80 60v110M160 60v110M240 60v110M320 60v110M400 60v110" stroke="#fff" stroke-width="4"/></svg>'

export async function mockConsole(page: Page, opts: { state?: object | null; signedIn?: boolean; calls?: string[] } = {}) {
  const { state = liveState(), signedIn = true, calls = [] } = opts
  if (signedIn) await page.addInitScript(s => localStorage.setItem('sb-supabase-auth-token', s), JSON.stringify(session))
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': 'content-range' }
  await page.route(SUPABASE + '/**', route => {
    const r = route.request(), url = new URL(r.url())
    if (r.method() === 'OPTIONS') return route.fulfill({ status: 200, headers: cors })
    if (url.pathname.endsWith('/token')) {
      return r.postDataJSON()?.password === 'correct-password' ? route.fulfill({ json: session, headers: cors })
        : route.fulfill({ status: 400, json: { error_code: 'invalid_credentials', msg: 'Invalid login credentials' }, headers: cors })
    }
    if (url.pathname.includes('/auth/')) return route.fulfill({ json: user, headers: cors })
    const rows = tables[url.pathname.split('/').pop()!] ?? []
    if (r.method() === 'HEAD') return route.fulfill({ status: 200, headers: { ...cors, 'content-range': `0-0/${rows.length}` } })
    return route.fulfill({ json: r.headers().accept?.includes('pgrst.object') ? rows[0] : rows, headers: cors })
  })
  await page.routeWebSocket(/supabase\.test/, () => {})
  await page.routeWebSocket(/\/ws\/state/, ws => { ws.onMessage(() => { if (state) ws.send(JSON.stringify(state)) }) })
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const r = route.request(), path = new URL(r.url()).pathname
    if (r.method() !== 'GET') calls.push(`${r.method()} ${path} ${r.postData() ?? ''}`)
    if (path === '/api/video_feed' || path === '/api/snapshot.jpg') return route.fulfill({ contentType: 'image/svg+xml', body: frame })
    if (path === '/api/sign') return route.fulfill({ contentType: 'text/event-stream', body: `retry: 60000\ndata: ${JSON.stringify({ sign: liveState().sign })}\n\n` })
    return route.fulfill({ json: api[path] ?? {} })
  })
}
