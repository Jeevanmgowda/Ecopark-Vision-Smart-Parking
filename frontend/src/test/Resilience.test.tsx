import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sign, verify } from '../../../supabase/functions/notify-alert/verify'
import { api } from '../parking/api'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { Feedback } from '../ui/Feedback'
import { toast } from '../ui/messages'

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('Requests', () => {
  it('reads again after a passing failure, but never repeats a change', async () => {
    const fetch = vi.fn(async () => answer(503, {}))
      .mockResolvedValueOnce(answer(503, {})).mockResolvedValueOnce(answer(200, { ok: 1 }))
    vi.stubGlobal('fetch', fetch)
    await expect(api('database')).resolves.toEqual({ ok: 1 })
    expect(fetch).toHaveBeenCalledTimes(2)
    await expect(api('settings', { a: 1 })).rejects.toThrow()
    expect(fetch).toHaveBeenCalledTimes(3)
  })
  it('names the field the service rejected', async () => {
    vi.stubGlobal('fetch', async () => answer(422, { detail: [{ loc: ['body', 'demoMinutes'], msg: 'Input should be less than or equal to 30' }] }))
    await expect(api('settings', {})).rejects.toThrow('Demo minutes: input should be less than or equal to 30.')
  })
})

describe('Failures and undo', () => {
  it('offers a way forward when a page cannot be drawn', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const caught = vi.fn()
    const Broken = () => { throw Error('no') }
    render(<ErrorBoundary caught={caught}><Broken /></ErrorBoundary>)
    expect(screen.getByRole('button', { name: 'Load again' })).toBeVisible()
    expect(caught).toHaveBeenCalledOnce()
  })
  it('undoes once, and keeps the offer when the same news repeats', () => {
    const undo = vi.fn()
    render(<Feedback />)
    act(() => { toast('Saved.', false, undo); toast('Saved.') })
    fireEvent.click(screen.getByRole('button', { name: 'Undo', hidden: true }))
    expect(undo).toHaveBeenCalledOnce()
    expect(screen.queryByText('Saved.')).toBeNull()
  })
})

describe('Signed alerts', () => {
  it('accepts a request once, and refuses changes, age and a missing secret', async () => {
    const now = 1_800_000_000, at = String(now), body = '{"kind":"full"}'
    const mac = await sign('secret', at, body)
    expect(await verify('secret', at, mac, body + ' ', now)).toBe(false)
    expect(await verify('other', at, mac, body, now)).toBe(false)
    expect(await verify('', at, await sign('x', at, body), body, now)).toBe(false)
    expect(await verify('secret', at, mac, body, now + 301)).toBe(false)
    expect(await verify('secret', at, mac, body, now)).toBe(true)
    expect(await verify('secret', at, mac, body, now)).toBe(false)
  })
})
