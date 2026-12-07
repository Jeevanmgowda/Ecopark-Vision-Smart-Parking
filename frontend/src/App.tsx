import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import Layout from './components/Layout'
import { AuthProvider, useAuth } from './lib/auth'
import { LiveProvider } from './lib/live'
import Analytics from './pages/Analytics'
import Display from './pages/Display'
import Live from './pages/Live'
import Login from './pages/Login'
import Models from './pages/Models'
import Overview from './pages/Overview'
import Reports from './pages/Reports'
import Settings from './pages/Settings'
import Sustainability from './pages/Sustainability'

function Protected() {
  const { member, loading } = useAuth()
  if (loading) return <div className="splash"><div className="mark">P</div></div>
  if (!member) return <Navigate to="/login" replace />
  return <LiveProvider><Layout /></LiveProvider>
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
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
      </AuthProvider>
    </BrowserRouter>
  )
}
