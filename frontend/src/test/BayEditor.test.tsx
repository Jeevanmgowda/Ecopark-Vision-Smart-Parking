import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import BayEditor from '../components/BayEditor'

const mockApi = vi.fn()

vi.mock('../lib/api', () => ({
  api: (...args: unknown[]) => mockApi(...args),
  token: async () => 'test-token',
}))

describe('BayEditor', () => {
  beforeEach(() => {
    mockApi.mockReset()
    mockApi.mockImplementation(async (path: string, opts?: unknown) => {
      if (path.startsWith('/api/layout') && !opts) {
        return { slots: [{ id: 'S1', type: 'standard', poly: [[0, 0], [20, 0], [20, 20], [0, 20]] }], entrance: [10, 10] }
      }
      if (path.startsWith('/api/layout')) {
        return { ok: true, message: 'Saved 1 bays' }
      }
      return {}
    })
    globalThis.fetch = vi.fn().mockResolvedValue({
      blob: async () => new Blob(['fake'], { type: 'image/jpeg' }),
    }) as unknown as typeof fetch
    URL.createObjectURL = vi.fn(() => 'blob:mock')
    URL.revokeObjectURL = vi.fn()
  })

  it('loads existing bays and saves layout', async () => {
    const onClose = vi.fn()
    render(<BayEditor onClose={onClose} />)

    expect(await screen.findByText(/1 bays/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Save layout' }))

    await waitFor(() => {
      expect(mockApi).toHaveBeenCalledWith(
        '/api/layout',
        expect.objectContaining({ body: expect.objectContaining({ slots: expect.any(Array) }) }),
      )
    })
  })

  it('clears bays when Clear is clicked', async () => {
    render(<BayEditor onClose={vi.fn()} />)
    expect(await screen.findByText(/1 bays/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    expect(screen.getByText(/0 bays/)).toBeInTheDocument()
  })
})
