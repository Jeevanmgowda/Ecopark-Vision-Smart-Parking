import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import BayStudio, { type BayClient } from '../parking/BayStudio'
import { clockwise, convex, snap } from '../parking/bayShape'

const square = [[100, 100], [200, 100], [200, 300], [100, 300]]

describe('bay geometry', () => {
  it('orders any click order clockwise from the top left', () => {
    for (const o of [[0, 1, 2, 3], [2, 0, 3, 1], [3, 2, 1, 0]]) expect(clockwise(o.map(i => square[i]))).toEqual(square)
  })
  it('rejects crossed and flat outlines', () => {
    expect(convex(square)).toBe(true)
    expect(convex([square[0], square[2], square[1], square[3]])).toBe(false)
    expect(convex([[0, 0], [50, 0], [100, 0], [150, 0]])).toBe(false)
  })
  it('snaps to corners first, then to stripes, and leaves far points alone', () => {
    const lines = [[100, 100, 100, 300]]
    expect(snap([106, 104], lines, [], 12)).toEqual([100, 100])
    expect(snap([105, 200], lines, [], 12)).toEqual([100, 200])
    expect(snap([160, 200], lines, [], 12)).toEqual([160, 200])
  })
})

describe('BayStudio', () => {
  const call = vi.fn()
  const save = vi.fn(async () => {})
  const client: BayClient = { call, file: async p => p, quick: async () => [], save }
  // The picture is 1000 x 500 but drawn at 500 px wide with a 40 px letterbox: coordinates must still match.
  const matrix = { inverse: () => ({ a: 2, d: 2, e: -200, f: -100 }) }

  beforeEach(() => {
    call.mockReset(); save.mockClear()
    call.mockImplementation(async (path: string) => {
      if (path === '') return { slots: [{ id: 'A01', status: 'available', prob: 0.1, poly: square }, { id: 'A02', status: 'occupied', prob: 0.9, poly: square }] }
      if (path === '/crops') return [{ id: 'A01', image: 'data:image/png;base64,AA' }]
      if (path === '/markings') return { markings: [], junctions: [] }
      return {}
    })
    vi.stubGlobal('DOMPoint', class {
      x: number; y: number
      constructor(x: number, y: number) { this.x = x; this.y = y }
      matrixTransform(m: { a: number; d: number; e: number; f: number }) { return { x: this.x * m.a + m.e, y: this.y * m.d + m.f } }
    })
    ;(SVGElement.prototype as any).getScreenCTM = () => matrix
    ;(SVGElement.prototype as any).setPointerCapture = () => {} // synthetic events have no active pointer
  })
  const open = (over = {}) => render(<BayStudio client={client} image="x.jpg" size={[1000, 500]} onClose={vi.fn()} saved={[
    { id: 'A01', type: 'standard', poly: square, confidence: 0.9, approved: true },
    { id: 'A02', type: 'standard', poly: square.map(([x, y]) => [x + 100, y]), confidence: 0.7, approved: false },
  ]} {...over} />)

  it('maps screen clicks to picture coordinates when adding a bay, with undo and redo', async () => {
    const { container } = open()
    fireEvent.click(screen.getByRole('button', { name: 'Add missing bay' }))
    const svg = container.querySelector('svg.bs-svg')!
    // Source points (600,100) (700,100) (700,300) (600,300), given out of order.
    for (const [x, y] of [[600, 100], [700, 300], [700, 100], [600, 300]])
      fireEvent.pointerDown(svg, { clientX: (x + 200) / 2, clientY: (y + 100) / 2, button: 0 })
    expect(screen.getByText(/3 bays/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(screen.getByText(/2 bays/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Redo' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save layout' }))
    await waitFor(() => expect(save).toHaveBeenCalled())
    const sent = (save.mock.calls as unknown as { id: string; poly: number[][] }[][][])[0][0]
    expect(sent[2]).toMatchObject({ id: 'S3', poly: [[600, 100], [700, 100], [700, 300], [600, 300]] })
  })

  it('shows review state, links cards to outlines and approves in bulk', async () => {
    const { container } = open()
    expect(await screen.findByAltText('Cutout of bay A01', {}, { timeout: 2000 })).toBeInTheDocument()
    expect(container.querySelectorAll('g.review')).toHaveLength(1)
    // A02's reading belongs to another outline with the same ID, so it must not be shown.
    expect(container.querySelector('.bs-card')!.textContent).toContain('available · 90%')
    expect(screen.getByText('Save to classify')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show bay A02 on the picture' }))
    expect(container.querySelector('g.chosen text')!.textContent).toContain('A02')
    fireEvent.change(screen.getByLabelText('Show bays'), { target: { value: 'Requires review' } })
    expect(container.querySelectorAll('.bs-card')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Approve all (1)' }))
    expect(container.querySelectorAll('g.review')).toHaveLength(0)
  })

  it('drags a corner and refuses crossed outlines', () => {
    const { container } = open()
    fireEvent.pointerDown(container.querySelector('g polygon')!, { clientX: 175, clientY: 150, button: 0 })
    fireEvent.pointerUp(container.querySelector('svg.bs-svg')!)
    const drag = (to: number[]) => {
      fireEvent.pointerDown(container.querySelectorAll('.bs-handle')[0], { clientX: 150, clientY: 100, button: 0 })
      fireEvent.pointerMove(container.querySelector('svg.bs-svg')!, { clientX: (to[0] + 200) / 2, clientY: (to[1] + 100) / 2 })
      fireEvent.pointerUp(container.querySelector('svg.bs-svg')!)
    }
    drag([90, 110])
    expect(container.querySelector('g polygon')!.getAttribute('points')).toMatch(/^90,110 /)
    drag([400, 400])
    expect(container.querySelector('g polygon')!.getAttribute('points')).toMatch(/^90,110 /)
    expect(screen.getByText(/cannot cross/)).toBeInTheDocument()
  })
})
