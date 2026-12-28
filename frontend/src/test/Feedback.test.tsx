import { act, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { Button } from '../ui/Button'
import { Dialog } from '../ui/Dialog'
import { Feedback } from '../ui/Feedback'
import { ask, toast } from '../ui/messages'
import { setTheme } from '../ui/theme'

describe('Shared interface parts', () => {
  it('resolves a question with the answer', async () => {
    render(<Feedback />)
    let answer!: Promise<boolean>
    act(() => { answer = ask({ title: 'Remove?', body: 'Gone for good.', action: 'Remove', danger: true }) })
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await expect(answer).resolves.toBe(true)
    act(() => { answer = ask({ title: 'Remove?', body: 'Gone for good.', action: 'Remove' }) })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await expect(answer).resolves.toBe(false)
    act(() => { answer = ask({ title: 'Cancel this reservation?', body: 'It goes back.', action: 'Cancel reservation', keep: 'Keep it' }) })
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Keep it' }))
    await expect(answer).resolves.toBe(false)
  })

  it('announces errors as alerts', () => {
    render(<Feedback />)
    act(() => toast('It failed', true))
    expect(screen.getByRole('alert', { hidden: true })).toHaveTextContent('It failed')
  })

  it('ignores further clicks until the work settles', async () => {
    let calls = 0, finish = () => {}
    render(<Button onClick={() => { calls++; return new Promise<void>(r => { finish = r }) }}>Reserve</Button>)
    const b = screen.getByRole('button', { name: 'Reserve' })
    fireEvent.click(b); fireEvent.click(b)
    expect(calls).toBe(1)
    await act(async () => finish())
    expect(b).toBeEnabled()
  })

  it('returns focus to the control that opened a dialog', () => {
    function Page() {
      const [open, set] = useState(false)
      return <><button onClick={() => set(true)}>Open</button>{open && <Dialog title="Hello" close={() => set(false)}>Text</Dialog>}</>
    }
    render(<Page />)
    const opener = screen.getByRole('button', { name: 'Open' })
    opener.focus(); fireEvent.click(opener)
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(opener).toHaveFocus()
  })

  it('stores the theme and drops the old key', () => {
    localStorage.setItem('parksense-theme', 'light')
    setTheme('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(localStorage.getItem('theme')).toBe('dark')
    expect(localStorage.getItem('parksense-theme')).toBeNull()
  })
})
