import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import Login from '../pages/Login'

const mockSignIn = vi.fn()
const mockSignUp = vi.fn()

vi.mock('../lib/auth', () => ({
  useAuth: () => ({
    session: null,
    member: null,
    pending: false,
    loading: false,
    signIn: mockSignIn,
    signUp: mockSignUp,
    signOut: vi.fn(),
    refreshSite: vi.fn(),
  }),
}))

describe('Login & Registration flow', () => {
  it('calls signIn on form submit', async () => {
    mockSignIn.mockResolvedValueOnce(null)
    render(<MemoryRouter><Login /></MemoryRouter>)
    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'owner@example.com' } })
    fireEvent.change(screen.getByLabelText(/password/i), { target: { value: 'secret123' } })
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }))

    await waitFor(() => {
      expect(mockSignIn).toHaveBeenCalledWith('owner@example.com', 'secret123')
    })
  })

  it('switches to create account mode and registers', async () => {
    mockSignUp.mockResolvedValueOnce({ error: null })
    render(<MemoryRouter><Login /></MemoryRouter>)
    fireEvent.click(screen.getByRole('tab', { name: /create account/i }))
    fireEvent.change(screen.getByLabelText(/name/i), { target: { value: 'Lot Owner' } })
    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'new@example.com' } })
    fireEvent.change(screen.getByLabelText(/^password$/i), { target: { value: 'password123' } })
    fireEvent.change(screen.getByLabelText(/confirm password/i), { target: { value: 'password123' } })
    fireEvent.click(screen.getByRole('button', { name: /create account|register/i }))

    await waitFor(() => {
      expect(mockSignUp).toHaveBeenCalledWith('Lot Owner', 'new@example.com', 'password123')
    })
  })
})
