import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Activity } from '../parking/screens/Reservations'
import type { Snapshot } from '../parking/types'

const at = (...d: [number, number, number, number, number]) => new Date(...d).getTime() / 1000

describe('Activity list', () => {
  it('dates the entries from earlier days, and only those', () => {
    const s = {
      now: at(2026, 11, 27, 7, 26),
      events: [
        { ts: at(2026, 11, 27, 0, 5), note: 'Today' },
        // Less than a day ago, but not today.
        { ts: at(2026, 11, 26, 23, 55), note: 'Yesterday' },
        { ts: at(2026, 10, 27, 7, 20), note: 'Last month' },
      ],
    } as unknown as Snapshot
    render(<Activity s={s} />)
    const [today, yesterday, month] = screen.getAllByRole('listitem').map(li => li.querySelector('time')!.textContent)
    expect(today).toMatch(/05/)
    expect(today).not.toMatch(/Dec|27/)
    expect(yesterday).toMatch(/Dec/)
    expect(yesterday).toMatch(/26/)
    expect(yesterday).toMatch(/55/)
    expect(month).toMatch(/Nov/)
  })
})
