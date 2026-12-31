import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  BrowserRouter,
  Link,
  NavLink,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from 'react-router-dom'
import {
  Activity,
  ArrowRight,
  Bell,
  BookOpen,
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Copy,
  Database,
  FileClock,
  Inbox,
  LayoutGrid,
  LoaderCircle,
  Menu,
  PanelLeft,
  Search,
  Settings2,
  UploadCloud,
  X,
} from 'lucide-react'
import '@fontsource-variable/inter'
import './style.css'
import { api, type Dashboard, Workspace } from './ui'
import { Overview, Quality } from './Overview'
import { ExportDialog, ImportDialog, Imports } from './Imports'
import { Rules } from './Rules'
import { Reviews } from './Reviews'
import { Records, PropertyDetail, History } from './Records'
import './layout.css'

const pages = [
  { name: 'Overview', path: '/', Icon: LayoutGrid },
  { name: 'Imports', path: '/imports', Icon: UploadCloud },
  { name: 'Property Records', path: '/properties', Icon: Building2 },
  { name: 'Review Queue', path: '/reviews', Icon: Inbox },
  { name: 'Duplicate Detection', path: '/duplicates', Icon: Copy },
  { name: 'Data Quality', path: '/quality', Icon: Activity },
  { name: 'Audit History', path: '/audit', Icon: FileClock },
  { name: 'Settings', path: '/settings', Icon: Settings2 },
]
function Brand() {
  return (
    <Link className="brand" to="/" aria-label="Verity home">
      <svg viewBox="0 0 40 36" width="36" height="34" aria-hidden>
        <path fill="#8886ff" d="M1 4Q.5 3 2 3H11L20 21 15 31Z" />
        <path fill="#4f46e5" d="M15 31L29 3H39L24.2 32Q23.7 33 22 33H16.7Q16 33 15 31Z" />
        <path fill="#332dbf" d="M15 31L20 21 17.1 15.2 12 25Z" />
      </svg>
      <span>Verity</span>
    </Link>
  )
}
function App() {
  const location = useLocation(),
    navigate = useNavigate()
  const [data, setData] = useState<Dashboard>()
  const [revision, setRevision] = useState(0),
    [error, setError] = useState('')
  const [collapsed, setCollapsed] = useState(false),
    [mobile, setMobile] = useState(false)
  const [menu, setMenu] = useState(''),
    [upload, setUpload] = useState(false)
  const [exportKind, setExport] = useState(''),
    [message, notify] = useState('')
  const [reviewer, setReviewer] = useState(() => localStorage.getItem('verity.reviewer') || 'Reviewer')
  const saveReviewer = (name: string) => {
    localStorage.setItem('verity.reviewer', name)
    setReviewer(name)
    notify('Reviewer name saved for future decisions')
  }
  const search = useRef<HTMLInputElement>(null)
  const page =
    pages.find((p) => location.pathname === p.path || location.pathname.startsWith(p.path + '/')) ||
    pages[0]
  const selected = ['/', '/quality'].includes(location.pathname)
    ? new URLSearchParams(location.search).get('import')
    : ''
  const reload = () => setRevision((r) => r + 1)
  useEffect(() => {
    const controller = new AbortController()
    setError('')
    api<Dashboard>('/api/dashboard' + (selected ? '?import_id=' + encodeURIComponent(selected) : ''), {
      signal: controller.signal,
    })
      .then(setData)
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message)
      })
    return () => controller.abort()
  }, [revision, selected])
  useEffect(() => {
    document.title = page.name + ' · Verity'
    setMenu('')
    setMobile(false)
    window.scrollTo(0, 0)
  }, [location.pathname, location.search, page.name])
  useEffect(() => {
    if (!message) return
    const timer = setTimeout(() => notify(''), 4600)
    return () => clearTimeout(timer)
  }, [message])
  useEffect(() => {
    const listener = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobile(false)
        setMenu('')
      }
      if (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault()
        search.current?.focus()
      }
    }
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [])
  if (!data)
    return (
      <div className="loading-app">
        {error ? (
          <>
            <CircleAlert />
            {error}
            <button className="btn" onClick={reload}>
              Try again
            </button>
          </>
        ) : (
          <LoaderCircle className="animate-spin" />
        )}
      </div>
    )
  const nav = (p: (typeof pages)[number]) => (
    <NavLink key={p.path} end={p.path === '/'} className="nav-item" to={p.path} title={p.name}>
      <p.Icon size={18} />
      <span>{p.name}</span>
      {p.path === '/reviews' && !!data.pending && <b>{data.pending}</b>}
    </NavLink>
  )
  return (
    <Workspace.Provider
      value={{
        data,
        revision,
        reload,
        notify,
        reviewer,
        saveReviewer,
        openImport: () => setUpload(true),
        openExport: (kind = 'clean') => setExport(kind),
      }}
    >
      <div className={'shell' + (collapsed ? ' collapsed' : '') + (mobile ? ' mobile-open' : '')}>
        {mobile && <button className="shade" onClick={() => setMobile(false)} aria-label="Close menu" />}
        <aside className="sidebar">
          <div className="brand-row">
            <Brand />
            <button
              className="iconbtn mobile-toggle"
              onClick={() => setMobile(false)}
              aria-label="Close sidebar"
            >
              <X size={18} />
            </button>
          </div>
          <nav aria-label="Main">
            <div className="nav-label">Workspace</div>
            {pages.slice(0, 3).map(nav)}
            <div className="nav-label">Data management</div>
            {pages.slice(3, 7).map(nav)}
          </nav>
          <div className="side-bottom">
            {nav(pages[7])}
            <Link to="/settings#rules" title="Rules guide" className="nav-item">
              <BookOpen size={18} />
              <span>Rules guide</span>
            </Link>
            <div className="local">
              <span className="local-icon">
                <Database size={18} />
              </span>
              <div>
                <strong>Local workspace</strong>
                <small>
                  <i className={error ? 'offline' : ''} />
                  {error ? 'Connection issue' : 'Connected'}
                </small>
              </div>
            </div>
          </div>
        </aside>
        <div className="content">
          <header className="topbar">
            <button
              className="iconbtn desktop-toggle"
              aria-label="Toggle sidebar"
              onClick={() => setCollapsed(!collapsed)}
            >
              <PanelLeft size={18} />
            </button>
            <button
              className="iconbtn mobile-toggle"
              aria-label="Open sidebar"
              onClick={() => setMobile(true)}
            >
              <Menu size={20} />
            </button>
            <span className="bar-divider" />
            <span className="crumb">
              Workspace <ChevronRight size={14} />
            </span>
            <strong>{page.name}</strong>
            <div className="top-spacer" />
            <form
              className="global-search"
              onSubmit={(e) => {
                e.preventDefault()
                const input = search.current!
                navigate('/properties?q=' + encodeURIComponent(input.value.trim()))
                input.value = ''
                input.blur()
              }}
            >
              <Search size={16} />
              <input aria-label="Search properties" ref={search} placeholder="Search properties…" />
              <kbd>Ctrl K</kbd>
            </form>
            <button
              className="iconbtn bell"
              aria-label="Notifications"
              onClick={() => setMenu(menu === 'alerts' ? '' : 'alerts')}
            >
              <Bell size={19} />
              {!!data.pending && <i />}
            </button>
            <span className="bar-divider" />
            <button
              className="profile"
              aria-label="Workspace profile"
              onClick={() => setMenu(menu === 'profile' ? '' : 'profile')}
            >
              <span>
                {reviewer === 'Reviewer'
                  ? 'OP'
                  : reviewer
                      .split(' ')
                      .map((n) => n[0])
                      .slice(0, 2)
                      .join('')
                      .toUpperCase()}
              </span>
              <ChevronDown size={14} />
            </button>
            {menu && (
              <>
                <button
                  className="menu-dismiss"
                  aria-label="Close popover"
                  onClick={() => setMenu('')}
                />
                <section className="panel popover">
                  {menu === 'profile' ? (
                    <>
                      <h3 className="break-words">{reviewer}</h3>
                      <p>Property Operations · Local workspace</p>
                      <Link to="/settings">
                        Workspace settings <ArrowRight size={15} />
                      </Link>
                    </>
                  ) : (
                    <>
                      <h3>Notifications</h3>
                      <p>
                        {data.pending
                          ? data.pending + ' open decisions across all imports.'
                          : 'No open reviews.'}
                      </p>
                      {!!data.pending && (
                        <Link to="/reviews">
                          Review queue <ArrowRight size={15} />
                        </Link>
                      )}
                      {!!data.pairs && (
                        <Link to="/duplicates">
                          {data.pairs} possible matches <ArrowRight size={15} />
                        </Link>
                      )}
                      <Link to="/audit">
                        View activity <ArrowRight size={15} />
                      </Link>
                    </>
                  )}
                </section>
              </>
            )}
          </header>
          <main>
            {error && (
              <div className="error-box">
                {error}{' '}
                <button className="underline" onClick={reload}>
                  Retry
                </button>
              </div>
            )}
            <Routes>
              <Route path="/" element={<Overview />} />
              <Route path="/imports" element={<Imports />} />
              <Route path="/properties" element={<Records />} />
              <Route path="/properties/:id" element={<PropertyDetail />} />
              <Route path="/reviews" element={<Reviews key="reviews" />} />
              <Route path="/duplicates" element={<Reviews key="duplicates" duplicates />} />
              <Route path="/quality" element={<Quality />} />
              <Route path="/audit" element={<History />} />
              <Route path="/settings" element={<Rules />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </main>
        </div>
        {upload && <ImportDialog onClose={() => setUpload(false)} />}
        {exportKind && <ExportDialog initial={exportKind} onClose={() => setExport('')} />}
        {message && (
          <div role="status" className="toast">
            <CheckCircle2 size={18} />
            {message}
          </div>
        )}
      </div>
    </Workspace.Provider>
  )
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>,
)
