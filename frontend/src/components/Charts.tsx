import { useEffect, useRef, useState, type PointerEvent, type ReactNode, type RefObject } from 'react'

/* Dependency-free SVG charts with a crosshair tooltip. */

export interface Series { name: string; color: string; dash?: boolean; points: [number, number, string?][] }

function niceTicks(min: number, max: number, count: number) {
  const span = max - min || 1
  const step0 = span / count
  const mag = Math.pow(10, Math.floor(Math.log10(step0)))
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => span / s <= count) || step0
  const out: number[] = []
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) out.push(+v.toFixed(10))
  return out
}

/** Value ticks that also mark a stated maximum, such as the size of the lot. */
function valueTicks(y0: number, y1: number, stated: boolean) {
  const out = niceTicks(y0, y1, 5), step = out[1] - out[0], last = out[out.length - 1]
  if (!stated || !(step > 0) || last >= y1) return out
  if (y1 - last < step * .6) out.pop()
  return [...out, y1]
}

/** Label recorded moments when there are few, and even steps when there are many. */
function timeTicks(xs: number[], x0: number, x1: number, n: number) {
  const own = [...new Set(xs)].sort((a, b) => a - b)
  if (own.length > 40) return Array.from({ length: n + 1 }, (_, i) => x0 + (x1 - x0) * i / n)
  const every = Math.ceil((own.length - 1) / n) || 1, gap = (x1 - x0) / n * .7, out: number[] = []
  own.forEach((v, i) => { if (i % every === 0 && (!out.length || v - out[out.length - 1] >= gap)) out.push(v) })
  return out
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(600)
  useEffect(() => {
    if (!ref.current) return
    const ro = new ResizeObserver(e => setW(Math.max(200, e[0].contentRect.width)))
    ro.observe(ref.current)
    return () => ro.disconnect()
  }, [])
  return [ref, w] as const
}

/** A finger leaves no hover state behind, so scrolling or tapping elsewhere closes the tooltip. */
function useDismiss(ref: RefObject<HTMLDivElement | null>, open: boolean, close: () => void) {
  const last = useRef(close)
  useEffect(() => { last.current = close })
  useEffect(() => {
    if (!open) return
    const out = (e: Event) => { if (e.type === 'scroll' || !ref.current?.contains(e.target as Node)) last.current() }
    addEventListener('pointerdown', out); addEventListener('scroll', out, true)
    return () => { removeEventListener('pointerdown', out); removeEventListener('scroll', out, true) }
  }, [ref, open])
}

export function Tip({ x, y, children }: { x: number; y: number; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: x + 14, top: y + 14 })
  useEffect(() => {
    const r = ref.current?.getBoundingClientRect()
    let left = x + 14, top = y + 14
    if (r && left + r.width > innerWidth - 8) left = x - r.width - 14
    if (r && top + r.height > innerHeight - 8) top = y - r.height - 14
    setPos({ left, top })
  }, [x, y])
  return <div ref={ref} className="tooltip" style={pos} role="tooltip">{children}</div>
}

export function LineChart({ series, yMin, yMax, yFmt = String, xFmt = (v: number) => v.toFixed(1), height = 250,
  empty = 'Waiting for data…', label }: {
  series: Series[]; yMin?: number; yMax?: number; yFmt?: (v: number) => string; xFmt?: (v: number) => string
  height?: number; empty?: string; label: string
}) {
  const [ref, W] = useWidth()
  const [hover, setHover] = useState<{ px: number; cx: number; cy: number } | null>(null)
  useDismiss(ref, !!hover, () => setHover(null))
  const live = series.filter(s => s.points.length)
  if (!live.length) return <div ref={ref} className="chart" style={{ height }}><div className="empty">{empty}</div></div>
  const H = height, m = { l: 50, r: 24, t: 10, b: 26 }
  const xs = live.flatMap(s => s.points.map(p => p[0]))
  const x0 = Math.min(...xs); let x1 = Math.max(...xs); if (x1 === x0) x1 = x0 + 1
  const ys = live.flatMap(s => s.points.map(p => p[1]))
  const y0 = yMin ?? Math.min(0, ...ys)
  let y1 = yMax ?? Math.max(...ys) * 1.1; if (y1 <= y0) y1 = y0 + 1
  const X = (v: number) => m.l + (v - x0) / (x1 - x0) * (W - m.l - m.r)
  const Y = (v: number) => H - m.b - (v - y0) / (y1 - y0) * (H - m.t - m.b)
  const nx = Math.max(2, Math.floor((W - m.l - m.r) / 110))
  const rows = valueTicks(y0, y1, yMax !== undefined)
  const at = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect(), px = (e.clientX - r.left) * W / r.width
    if (px >= m.l && px <= W - m.r) setHover({ px, cx: e.clientX, cy: e.clientY })
  }
  let tip: ReactNode = null, dots: ReactNode = null
  if (hover) {
    const xv = x0 + (hover.px - m.l) / (W - m.l - m.r) * (x1 - x0)
    let title = xFmt(xv)
    const near = live.map((s, i) => {
      let best = s.points[0]
      for (const p of s.points) if (Math.abs(p[0] - xv) < Math.abs(best[0] - xv)) best = p
      if (i === 0 && best[2]) title = best[2]
      return { s, best }
    })
    dots = near.map(({ s, best }) => <circle key={s.name} cx={X(best[0])} cy={Y(best[1])} r={4} fill={s.color} stroke="var(--surface)" strokeWidth={2} />)
    tip = <Tip x={hover.cx} y={hover.cy}><div className="t-title">{title}</div>
      {near.map(({ s, best }) => <div className="t-row" key={s.name}><span><i style={{ background: s.color }} />{s.name}</span><b>{yFmt(best[1])}</b></div>)}</Tip>
  }
  return (
    <div ref={ref} className="chart" style={{ height }}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}
        onPointerDown={at} onPointerMove={at} onPointerLeave={e => { if (e.pointerType === 'mouse') setHover(null) }}>
        <g className="grid">{rows.map(t => <line key={t} x1={m.l} x2={W - m.r} y1={Y(t)} y2={Y(t)} />)}</g>
        <g className="axis">
          {rows.map(t => <text key={t} x={m.l - 8} y={Y(t) + 4} textAnchor="end">{yFmt(t)}</text>)}
          {timeTicks(xs, x0, x1, nx).map(v => <text key={v} x={X(v)} y={H - 6} textAnchor="middle">{xFmt(v)}</text>)}
        </g>
        <line className="baseline" x1={m.l} x2={W - m.r} y1={Y(y0)} y2={Y(y0)} />
        {live.map(s => {
          const d = s.points.map((p, i) => (i ? 'L' : 'M') + X(p[0]).toFixed(1) + ',' + Y(p[1]).toFixed(1)).join('')
          const last = s.points[s.points.length - 1]
          return <g key={s.name}>
            <path d={d} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" strokeDasharray={s.dash ? '5 4' : undefined} />
            <circle cx={X(last[0])} cy={Y(last[1])} r={4} fill={s.color} stroke="var(--surface)" strokeWidth={2} />
          </g>
        })}
        {hover && <line className="crosshair" x1={hover.px} x2={hover.px} y1={m.t} y2={H - m.b} />}
        {dots}
      </svg>
      {tip}
    </div>
  )
}

export function BarChart({ data, fmt = String, color = 'var(--series-1)', height = 220, label, empty = 'No data yet' }: {
  data: { label: string; value: number; sub?: string }[]; fmt?: (v: number) => string; color?: string; height?: number; label: string; empty?: string
}) {
  const [ref, W] = useWidth()
  const [hover, setHover] = useState<{ i: number; cx: number; cy: number } | null>(null)
  useDismiss(ref, !!hover, () => setHover(null))
  if (!data.length) return <div ref={ref} className="chart" style={{ height }}><div className="empty">{empty}</div></div>
  const H = height, m = { l: 50, r: 10, t: 10, b: 26 }
  const max = (Math.max(...data.map(d => d.value)) || 1) * 1.1
  const ticks = niceTicks(0, max, 4)
  const bw = (W - m.l - m.r) / data.length
  const Y = (v: number) => H - m.b - v / max * (H - m.t - m.b)
  const every = Math.ceil(data.length / Math.max(1, Math.floor((W - m.l) / 70)))
  return (
    <div ref={ref} className="chart" style={{ height }}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} onPointerLeave={e => { if (e.pointerType === 'mouse') setHover(null) }}>
        <g className="grid">{ticks.map(t => <line key={t} x1={m.l} x2={W - m.r} y1={Y(t)} y2={Y(t)} />)}</g>
        <g className="axis">{ticks.map(t => <text key={t} x={m.l - 8} y={Y(t) + 4} textAnchor="end">{fmt(t)}</text>)}
          {data.map((d, i) => i % every === 0 && <text key={i} x={m.l + bw * (i + .5)} y={H - 6} textAnchor="middle">{d.label}</text>)}</g>
        {data.map((d, i) => {
          const h = Math.max(0, H - m.b - Y(d.value)), w = Math.min(36, bw - 4), r = Math.min(4, h, w / 2), x = m.l + bw * i + (bw - w) / 2
          return <g key={i} onPointerDown={e => setHover({ i, cx: e.clientX, cy: e.clientY })} onPointerMove={e => setHover({ i, cx: e.clientX, cy: e.clientY })}>
            <rect x={m.l + bw * i} y={m.t} width={bw} height={H - m.t - m.b} fill="transparent" />
            <path d={`M${x},${H - m.b} v${r - h} q0,${-r} ${r},${-r} h${w - 2 * r} q${r},0 ${r},${r} v${h - r} z`} fill={color} opacity={hover && hover.i !== i ? .55 : 1} />
          </g>
        })}
        <line className="baseline" x1={m.l} x2={W - m.r} y1={H - m.b} y2={H - m.b} />
      </svg>
      {hover && <Tip x={hover.cx} y={hover.cy}><div className="t-title">{data[hover.i].label}</div>
        <div className="t-row"><span>{label}</span><b>{fmt(data[hover.i].value)}</b></div>
        {data[hover.i].sub && <div className="t-row"><span>{data[hover.i].sub}</span></div>}</Tip>}
    </div>
  )
}

export function HBars({ rows, fmt = (v: number) => v.toFixed(3), max, empty = 'No data yet' }: {
  rows: { name: string; value: number; detail?: string }[]; fmt?: (v: number) => string; max?: number; empty?: string
}) {
  const [hover, setHover] = useState<{ i: number; cx: number; cy: number } | null>(null)
  if (!rows.length) return <div className="empty">{empty}</div>
  const mx = max ?? Math.max(...rows.map(r => r.value), 1e-9)
  return (
    <div className="hbars" onMouseLeave={() => setHover(null)}>
      {rows.map((r, i) => (
        <div className="hbar" key={r.name} onMouseMove={e => setHover({ i, cx: e.clientX, cy: e.clientY })}>
          <span className="name" title={r.name}>{r.name}</span>
          <div className="track"><div className="fill" style={{ width: `${Math.max(0, Math.min(1, r.value / mx)) * 100}%` }} /></div>
          <span className="val">{fmt(r.value)}</span>
        </div>
      ))}
      {hover && <Tip x={hover.cx} y={hover.cy}><div className="t-title">{rows[hover.i].name}</div>
        <div className="t-row"><span>Value</span><b>{fmt(rows[hover.i].value)}</b></div>
        {rows[hover.i].detail && <div className="t-row"><span>{rows[hover.i].detail}</span></div>}</Tip>}
    </div>
  )
}
