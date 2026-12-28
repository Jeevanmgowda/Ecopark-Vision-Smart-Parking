import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Emissions from '../parking/Emissions'

const answer = {
  hours: [{ hour: 1, observed: 60, arrivals: 3, unguided: 300, guided: 60 }],
  bands: [{ from: 0, arrivals: 3, unguided: 300, guided: 60 }],
  metres: 30,
  litresPerSecond: 0.0004,
  kgPerSecond: 0.001,
  assumptions: {
    base_search_seconds: 45, max_search_seconds: 900, guided_speed_mps: 3, crawl_fuel_lph: 1.5, petrol_share: 0.7,
    co2_kg_per_l_petrol: 2.31, co2_kg_per_l_diesel: 2.68, fuel_price_per_l: 103, currency: 'INR', tree_kg_co2_per_year: 21,
  },
}

describe('Emissions of a camera replay', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(answer))))
  })

  it('warns next to the totals, before the charts, that they are not a real day', async () => {
    render(<Emissions lot="replay" />)
    const warning = await screen.findByRole('note')
    expect(warning).toHaveTextContent('faster than real time')
    const chart = screen.getByRole('heading', { name: /^Total CO₂/ })
    expect(warning.compareDocumentPosition(chart) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getAllByText(/faster than real time/)).toHaveLength(1)
  })

  it('does not warn about the other lots', async () => {
    render(<Emissions lot="demo" />)
    await screen.findByRole('heading', { name: /^Total CO₂/ })
    expect(screen.queryByRole('note')).toBeNull()
  })
})
