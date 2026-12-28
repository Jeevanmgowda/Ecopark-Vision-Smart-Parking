import { fireEvent, render, screen } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { layout, neighbour } from '../parking/geometry'
import ParkingMap from '../parking/ParkingMap'
import type { Bay } from '../parking/types'

const bay = (id: string, x: number, y: number, state = 'free'): Bay => ({ id, state, distance: 1, x, y })
const bays = [bay('A-01', .2, .3), bay('A-02', .3, .3, 'occupied'), bay('B-01', .2, .6), bay('B-02', .3, .6, 'held')]

describe('Parking map', () => {
  beforeAll(() => {
    // jsdom does no layout, and the map waits to know its size.
    vi.stubGlobal('ResizeObserver', class {
      cb: ResizeObserverCallback
      constructor(cb: ResizeObserverCallback) { this.cb = cb }
      observe() { this.cb([{ contentRect: { width: 800, height: 500 } }] as unknown as ResizeObserverEntry[], this as unknown as ResizeObserver) }
      unobserve() {}
      disconnect() {}
    })
  })

  it('keeps every camera bay inside the drawing, without overlap', () => {
    const s = layout(bays, false)
    for (const b of s.bays) {
      expect(b.x - b.w / 2).toBeGreaterThanOrEqual(s.x)
      expect(b.x + b.w / 2).toBeLessThanOrEqual(s.x + s.w)
    }
    expect(s.bays[1].x - s.bays[0].x).toBeGreaterThanOrEqual(s.bays[0].w)
  })

  it('moves to the nearest bay in the direction of the arrow key', () => {
    const { bays: b } = layout(bays, false)
    expect(neighbour(b, 'A-01', 'ArrowRight')).toBe('A-02')
    expect(neighbour(b, 'A-01', 'ArrowDown')).toBe('B-01')
    expect(neighbour(b, 'A-01', 'ArrowLeft')).toBeUndefined()
  })

  it('shows every state but only lets free bays be chosen', () => {
    const pick = vi.fn()
    const { container } = render(<ParkingMap title="Lot" bays={bays} pick={pick} pickable={b => b.state === 'free'} />)
    const at = (id: string) => container.querySelector(`[data-bay="${id}"]`)!
    expect(at('A-02')).toHaveTextContent('A-02: Occupied')
    expect(at('B-02')).toHaveTextContent('B-02: Reserved')
    fireEvent.click(at('A-02'))
    expect(pick).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'A-01, available' }))
    expect(pick).toHaveBeenCalledWith('A-01')
  })
})

describe('Parking map on a tall screen', () => {
  it('puts the entry side first and keeps right turns to the right', () => {
    const lot = [
      { ...bay('A-01', .2, .85), aisle: .7 },
      { ...bay('D-01', .2, .1), aisle: .25 },
    ]
    const { bays: [a, d], road } = layout(lot, true)
    const [entryX, entryY] = road!(75, 545), [, exitY] = road!(880, 40)
    expect(entryY).toBeLessThan(exitY)
    expect(a.x).toBeLessThan(d.x)
    // Driving in from the entry points right on screen, so a right turn goes down.
    expect(road!(75, 400)[0]).toBeGreaterThan(entryX)
    expect(road!(300, 400)[1]).toBeGreaterThan(entryY)
    expect(a.open).toBe('right')
  })
})
