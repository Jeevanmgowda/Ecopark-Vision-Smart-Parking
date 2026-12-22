import { useEffect, useState } from 'react'
import { Maximize, WifiOff } from 'lucide-react'
import { Brand } from '../ui/Logo'

/* Full-screen entry sign (public, no sign-in): shows only the sign text. */
export default function Display() {
  const [sign, setSign] = useState<{ line1: string; line2: string; status: string } | null>(null)
  const [lost, setLost] = useState(false)
  useEffect(() => {
    document.title = 'Entry display'
    const es = new EventSource('/api/sign')
    es.onmessage = e => { const d = JSON.parse(e.data); setLost(false); if (d.sign) setSign(d.sign) }
    es.onopen = () => setLost(false)
    es.onerror = () => setLost(true) // the browser keeps retrying
    return () => es.close()
  }, [])
  // An old count at the gate is worse than none.
  const current = lost ? null : sign
  return (
    <div className="display">
      <header>
        <Brand />
        <div className="row">
          {lost && <span className="conn" role="status"><WifiOff aria-hidden="true" />Reconnecting</span>}
          {document.fullscreenEnabled && <button className="btn btn-plain btn-icon" aria-label="Toggle full screen"
            onClick={() => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()}><Maximize /></button>}
        </div>
      </header>
      <main className={'sign ' + (current ? current.status : 'idle')}>
        <h1 className="l1">{current?.line1 ?? 'Parking'}</h1>
        <p className="l2">{current ? current.line2 : lost ? 'Live count unavailable. Follow the signs on site.' : 'Connecting…'}</p>
      </main>
      <footer>Switch off your engine while you wait</footer>
    </div>
  )
}
