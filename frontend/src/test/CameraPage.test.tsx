import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import CameraPage from '../parking/screens/CameraPage'
import type { Snapshot } from '../parking/types'

const demo = 'camera_demo_UFPR05_cloudy_2013-03-14.mp4'
const sunny = 'pklot_pucpr_sunny_2012-09-15.mp4'
const rainy = 'pklot_pucpr_rainy_2012-10-11.mp4'

const snapshot = (playing?: string) =>
  ({
    videos: ['cam1_overhead_sunny.mp4', demo, rainy, sunny],
    layout: [],
    uploadLimit: 4e6,
    feed: playing && {
      fps: 7,
      method: 'ensemble',
      clock: '',
      frame_size: [1280, 720],
      source: { name: playing, kind: 'video' },
      accuracy: {},
    },
  }) as unknown as Snapshot

const menu = () => screen.getByRole('combobox', { name: 'Recording' })

describe('Recording menu', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)))
  })

  it('starts on the recording that is playing', () => {
    render(<CameraPage s={snapshot(sunny)} act={vi.fn()} />)
    expect(menu()).toHaveValue(sunny)
  })

  it('waits for the first frame of a source that was just connected', () => {
    const s = snapshot(sunny)
    Object.assign(s.feed!, { source: null, frame_size: null, fps: null })
    render(<CameraPage s={s} act={vi.fn()} />)
    expect(menu()).toHaveValue(demo)
  })

  it('follows a change made elsewhere until the admin picks one', () => {
    const { rerender } = render(<CameraPage s={snapshot(sunny)} act={vi.fn()} />)
    rerender(<CameraPage s={snapshot(rainy)} act={vi.fn()} />)
    expect(menu()).toHaveValue(rainy)
    fireEvent.change(menu(), { target: { value: demo } })
    rerender(<CameraPage s={snapshot(sunny)} act={vi.fn()} />)
    expect(menu()).toHaveValue(demo)
  })

  it('returns to the playing recording after looking at another source type', () => {
    render(<CameraPage s={snapshot(sunny)} act={vi.fn()} />)
    const type = screen.getByRole('combobox', { name: 'Source type' })
    fireEvent.change(type, { target: { value: 'dataset' } })
    expect(screen.getByRole('combobox', { name: 'Camera view' })).toHaveValue('UFPR04')
    fireEvent.change(type, { target: { value: 'video' } })
    expect(menu()).toHaveValue(sunny)
  })

  it('offers a demo recording when nothing in the list is playing', () => {
    const { rerender } = render(<CameraPage s={snapshot()} act={vi.fn()} />)
    expect(menu()).toHaveValue(demo)
    rerender(<CameraPage s={snapshot('Network camera')} act={vi.fn()} />)
    expect(menu()).toHaveValue(demo)
  })
})
