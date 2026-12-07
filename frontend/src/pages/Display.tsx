import { useEffect, useState } from 'react'

/* Full-screen entry sign (public, no sign-in): shows only the sign text. */
export default function Display() {
  const [sign, setSign] = useState<{ line1: string; line2: string; status: string } | null>(null)
  useEffect(() => {
    document.title = 'Entry display'
    const es = new EventSource('/api/sign')
    es.onmessage = e => { const d = JSON.parse(e.data); if (d.sign) setSign(d.sign) }
    return () => es.close()
  }, [])
  return (
    <div className="display">
      <div className={'sign ' + (sign?.status ?? '')}>
        <div className="title">PARKING</div>
        <div className="l1">{sign?.line1 ?? '----'}</div>
        <div className="l2">{sign?.line2 ?? ''}</div>
        <div className="foot">Switch off your engine while you wait</div>
      </div>
    </div>
  )
}
