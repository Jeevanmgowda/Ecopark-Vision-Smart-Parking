import { lazy, Suspense } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import Layout from './components/Layout'
import { AuthProvider, useAuth } from './lib/auth'
import { LiveProvider } from './lib/live'
import { Feedback } from './ui/Feedback'
import { Mark } from './ui/Logo'

const Analytics = lazy(() => import('./pages/Analytics'))
const Display = lazy(() => import('./pages/Display'))
const Live = lazy(() => import('./pages/Live'))
const Login = lazy(() => import('./pages/Login'))
const Models = lazy(() => import('./pages/Models'))
const Overview = lazy(() => import('./pages/Overview'))
const Reports = lazy(() => import('./pages/Reports'))
const Settings = lazy(() => import('./pages/Settings'))
const Sustainability = lazy(() => import('./pages/Sustainability'))

function Protected() {
  const { member, loading } = useAuth()
  if (loading) return <div className="splash" role="status" aria-label="Loading"><Mark size={48} /></div>
  if (!member) return <Navigate to="/login" replace />
  return <LiveProvider><Layout /></LiveProvider>
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Suspense fallback={<div className="splash" role="status">Loading…</div>}>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/display" element={<Display />} />
          <Route element={<Protected />}>
            <Route index element={<Overview />} />
            <Route path="live" element={<Live />} />
            <Route path="analytics" element={<Analytics />} />
            <Route path="sustainability" element={<Sustainability />} />
            <Route path="models" element={<Models />} />
            <Route path="reports" element={<Reports />} />
            <Route path="settings" element={<Settings />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </Suspense>
        <Feedback />
      </AuthProvider>
    </BrowserRouter>
  )
}
