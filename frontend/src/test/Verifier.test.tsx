import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { Verifier } from '../parking/screens/Reservations'
import type { Pass, Snapshot } from '../parking/types'

const pass = (id: number, bay: string, checked: number): Pass =>
  ({ id, bay, state: checked ? 'checked' : 'held', created: 1, expires: 2, pass: 'p' + id, checked })

describe('Attendant check', () => {
  it('names the bay of the scanned pass, whatever else was refreshed meanwhile', async () => {
    // The page already shows pass 7 as checked in, and a colleague has just checked in pass 8.
    const before = { fresh: true, active: [pass(8, 'B-02', 0), pass(7, 'A-01', 5)] } as Snapshot
    const after = { ...before, active: [pass(8, 'B-02', 6), pass(7, 'A-01', 5)] }
    const attempt = vi.fn(async () => ({ ok: true, message: '', status: 200, data: after, pass: { id: 7, bay: 'A-01' } }))
    render(<Verifier s={before} attempt={attempt} />)
    fireEvent.change(screen.getByLabelText('Check-in code'), { target: { value: 'p7' } })
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }))
    expect(await screen.findByText('Valid. Send them to A-01')).toBeInTheDocument()
    expect(screen.getByText('Pass #7 is checked in.')).toBeInTheDocument()
  })
})
