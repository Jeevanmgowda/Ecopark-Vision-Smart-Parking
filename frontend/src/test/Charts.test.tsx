import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { BarChart, HBars, LineChart } from '../components/Charts'

describe('Charts', () => {
  it('renders empty state when LineChart has no points', () => {
    render(<LineChart label="Occupancy" series={[{ name: 'Actual', color: '#257de0', points: [] }]} />)
    expect(screen.getByText('Waiting for data…')).toBeInTheDocument()
  })

  it('renders LineChart SVG with accessible label', () => {
    render(
      <LineChart
        label="Occupancy"
        series={[{ name: 'Actual', color: '#257de0', points: [[8, 0.25, '08:00'], [9, 0.5, '09:00']] }]}
      />,
    )
    expect(screen.getByRole('img', { name: 'Occupancy' })).toBeInTheDocument()
  })

  it('renders BarChart empty message and data bars', () => {
    const { rerender } = render(<BarChart label="Revenue" data={[]} empty="No sessions" />)
    expect(screen.getByText('No sessions')).toBeInTheDocument()
    rerender(<BarChart label="Revenue" data={[{ label: 'Mon', value: 120 }, { label: 'Tue', value: 240 }]} />)
    expect(screen.getByRole('img', { name: 'Revenue' })).toBeInTheDocument()
  })

  it('renders HBars rows with formatted values', () => {
    render(<HBars rows={[{ name: 'CNN', value: 0.94 }, { name: 'SVM', value: 0.86 }]} fmt={v => `${(v * 100).toFixed(0)}%`} max={1} />)
    expect(screen.getByText('CNN')).toBeInTheDocument()
    expect(screen.getByText('94%')).toBeInTheDocument()
  })
})
