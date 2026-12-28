import { FormEvent, ReactNode, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { Link, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import {
  Activity, AlertTriangle, ArrowUpRight, Bell, Check, ChevronDown, CircleHelp,
  ClipboardList, Download, FilePlus2, FileText, FlaskConical, Gauge, Globe2, Layers3, Menu, RotateCcw,
  Network, Printer, Search, ShieldCheck, Siren, SlidersHorizontal, Sparkles, Target, X,
} from 'lucide-react'
import {
  Area, AreaChart, CartesianGrid, Cell, Line, Pie, PieChart, ResponsiveContainer,
  Tooltip, XAxis, YAxis,
} from 'recharts'
import { Path as LeafletPath } from 'leaflet'
import type { GeoJsonObject } from 'geojson'
import { CircleMarker, GeoJSON, LayersControl, LayerGroup, MapContainer, Pane, Popup, TileLayer } from 'react-leaflet'
import MetricCard from './components/MetricCard'

const API = (import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:8000/api').replace(/\/+$/, '')
let writeToken: string | null = null
const categoryColors: Record<string, string> = {
  'Animal Health': '#f5b33d', 'Human Health': '#f16b5b', 'Environmental Health': '#65b981',
}
const navItems = [
  { path: '/', label: 'Intelligence Overview', icon: Gauge },
  { path: '/geo-intelligence', label: 'Geo-Intelligence', icon: Globe2 },
  { path: '/relationships', label: 'Relationship Engine', icon: Network },
  { path: '/missing-evidence', label: 'Missing Evidence', icon: CircleHelp },
  { path: '/explainability', label: 'Uncertainty & Evidence', icon: Sparkles },
  { path: '/investigations', label: 'Investigation Centre', icon: ClipboardList },
  { path: '/research-lab', label: 'Research Laboratory', icon: FlaskConical },
]

type EventRecord = {
  id: string; event_id: string; category: string; observation_type: string; latitude: number; longitude: number
  location: string; observed_at: string; reported_at: string; source_type: string; source_reliability: number
  follow_up: string; missing_fields: string[]; investigation_status: string; cluster_id: string | null
}
type Relationship = {
  source: string; target: string; score: number; baseline_score: number; temporal_similarity: number
  geographic_similarity: number; source_reliability: number; evidence_completeness: number
  distance_km: number; shared_attributes: string[]; missing_evidence: string[]
  explanation: string[]; status: string
}
type MissingWorkItem = {
  work_item_id: string; work_item_type: string; record_id: string; event_id: string
  field_key: string; field: string; category: string; location: string
  reported_at: string; reported_at_future: boolean; status: string; is_active: boolean
  priority: string; task_id: string | null; task_assignment: string
  linked_investigation_id: string | null; action: string
}
type Investigation = {
  id: string; event_id: string; location: string; status: string; priority: string; created_at: string
  sla_hours: number; notes: string; history: { at: string; changes: string[] }[]; age_hours: number
  sla_breached: boolean; hours_remaining: number; hours_overdue: number
}
type SimulationComparison = {
  record_id: string; original_follow_up: string; scenario_follow_up: string
  region: string; original_location: string; scenario_location: string; original_reported_at: string
  scenario_reported_at: string; missing_fields_before: string; missing_fields_after: string
}
type SimulationResult = Record<string, unknown> & {
  run_id: string; created_at: string; record_count: number; modified_record_count: number
  dataset_comparison: SimulationComparison[]; follow_up_tasks_created: number
  follow_up_tasks_reused: number; closed_follow_up_items_not_reopened: number
  follow_ups_removed: number; original_completeness: number; simulated_completeness: number
  uncertainty_after: number; uncertainty_components: Record<string, number>
  delayed_reports: number; reporting_delay_items_added: number; duplicate_records_added: number
  duplicate_review_tasks_created: number; location_precision_impacts: number
  unrelated_nearby_events_added: number; evidence_gap_items_detected: number
  unique_records_with_evidence_gaps: number; baseline_links: number; evidence_aware_links: number
  unrelated_nearby_suggested_links: number
  interpretation: string
  priority_changes: { record_id: string; field: string; priority: string; priority_rationale: string }[]
  parameters: Record<string, number>
}
const DEFAULT_SIMULATION_SETTINGS = {
  missing_follow_up_percent: 40, reporting_delay_hours: 0, duplicate_frequency_percent: 0,
  location_precision_km: 0, unrelated_nearby_events: 0,
}
type Dashboard = {
  metrics: Record<string, number>; events: EventRecord[]; relationships: Relationship[]
  investigations: Investigation[]; regional_counts: { name: string; count: number }[]
  recent_alerts: { id: string; message: string; level: string }[]
  activity: { day: string; reports: number; linked: number }[]
}
type AppState = { data: Dashboard | null; refresh: () => Promise<void>; error: string }
const AppContext = createContext<AppState>({ data: null, refresh: async () => {}, error: '' })
const useApp = () => useContext(AppContext)

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? 'GET').toUpperCase()
  const isWrite = !['GET', 'HEAD', 'OPTIONS'].includes(method)
  if (isWrite && !writeToken) {
    const enteredToken = window.prompt('Enter the demo write token provided by the project owner.')
    if (!enteredToken?.trim()) throw new Error('Write access was not provided.')
    writeToken = enteredToken.trim()
  }
  const headers = new Headers(init?.headers)
  headers.set('Content-Type', 'application/json')
  if (isWrite && writeToken) headers.set('Authorization', `Bearer ${writeToken}`)
  const response = await fetch(`${API}${path}`, {
    ...init,
    headers,
  })
  if (!response.ok) {
    const body = await response.json().catch(() => ({ detail: response.statusText }))
    if (response.status === 401 && isWrite) writeToken = null
    throw new Error(body.detail || `Request failed (${response.status})`)
  }
  return response.json() as Promise<T>
}

function App() {
  const [data, setData] = useState<Dashboard | null>(null)
  const [error, setError] = useState('')
  const refresh = useCallback(async () => {
    try { setData(await request<Dashboard>('/dashboard')); setError('') }
    catch (err) { setError(err instanceof Error ? err.message : 'Unable to reach the TRACE-ONE API.') }
  }, [])
  useEffect(() => { void refresh(); const timer = window.setInterval(() => void refresh(), 60000); return () => window.clearInterval(timer) }, [refresh])
  const state = useMemo(() => ({ data, refresh, error }), [data, refresh, error])
  return <AppContext.Provider value={state}><Shell /><AddReportDialog /></AppContext.Provider>
}

function Shell() {
  const location = useLocation()
  const navigate = useNavigate()
  const active = navItems.find(item => item.path === location.pathname)?.label ?? navItems[0].label
  const [mobileOpen, setMobileOpen] = useState(false)
  const [notificationsOpen, setNotificationsOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [matches, setMatches] = useState<EventRecord[]>([])
  const [searchError, setSearchError] = useState('')
  const [searchLoading, setSearchLoading] = useState(false)
  const searchRequestId = useRef(0)
  const searchInput = useRef<HTMLInputElement>(null)
  const { data, error } = useApp()
  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        searchInput.current?.focus()
      }
    }
    window.addEventListener('keydown', handleShortcut)
    return () => window.removeEventListener('keydown', handleShortcut)
  }, [])
  useEffect(() => {
    const requestId = ++searchRequestId.current
    if (!search.trim()) { setMatches([]); setSearchError(''); setSearchLoading(false); return }
    setMatches([])
    setSearchError('')
    setSearchLoading(true)
    const controller = new AbortController()
    const timeout = window.setTimeout(() => {
      void request<EventRecord[]>(`/events?search=${encodeURIComponent(search)}`, { signal: controller.signal })
        .then(results => {
          if (searchRequestId.current === requestId) setMatches(results)
        })
        .catch(error => {
          if (controller.signal.aborted || searchRequestId.current !== requestId) return
          setMatches([])
          setSearchError(error instanceof Error ? error.message : 'Report search failed.')
        })
        .finally(() => {
          if (searchRequestId.current === requestId) setSearchLoading(false)
        })
    }, 180)
    return () => {
      window.clearTimeout(timeout)
      controller.abort()
      if (searchRequestId.current === requestId) searchRequestId.current += 1
    }
  }, [search])
  return <>
    <aside className={`sidebar ${mobileOpen ? 'sidebar-open' : ''}`}>
      <Link to="/" className="brand">
        <span className="brand-mark"><Activity size={21} /></span>
        <span><strong>TRACE<span>-</span>ONE</strong><small>ONE HEALTH INTELLIGENCE</small></span>
      </Link>
      <div className="side-label">SURVEILLANCE</div>
      <nav className="side-nav">
        {navItems.map(({ path, label, icon: Icon }, index) => <NavLink key={path} to={path}
          onClick={() => setMobileOpen(false)} end={path === '/'} className={({ isActive }) => `nav-link ${isActive ? 'nav-active' : ''}`}>
          <Icon size={17} strokeWidth={1.8} /><span>{label}</span>{index === 3 && data?.metrics.missing_follow_ups ? <span className="nav-count">{data.metrics.missing_follow_ups}</span> : null}
        </NavLink>)}
      </nav>
      <div className="sidebar-bottom">
        <div className="health-pulse"><span className="pulse-dot" /><span><b>System online</b><small>Simulation environment</small></span></div>
        <div className="sidebar-caption">SYNTHETIC DATA ONLY</div>
        <div className="profile"><div className="avatar">RO</div><span><b>Research Operator</b><small>Analyst access</small></span><ChevronDown size={14} /></div>
      </div>
    </aside>
    {mobileOpen && <button className="mobile-backdrop" onClick={() => setMobileOpen(false)} aria-label="Close navigation" />}
    <main className="main-shell">
      <header className="topbar">
        <button className="icon-btn mobile-menu" onClick={() => setMobileOpen(!mobileOpen)} aria-label="Toggle navigation"><Menu size={18} /></button>
        <div className="crumb"><span>TRACE-ONE</span><span className="crumb-slash">/</span><b>{active}</b></div>
        <div className="topbar-actions">
          <div className="global-search">
            <Search size={15} /><input ref={searchInput} value={search} onChange={event => setSearch(event.target.value)} placeholder="Search reports, regions..." />
            <kbd>Ctrl K</kbd>
            {search.trim() && <div className="search-results">{searchError ? <span className="search-error">Search unavailable: {searchError}</span> : matches.length ? matches.slice(0, 5).map(item =>
              <button key={item.id} onClick={() => { setSearch(''); navigate(`/geo-intelligence?report=${encodeURIComponent(item.id)}`) }}>
                <b>{item.id}</b><span>{item.location} · {item.category}</span>
              </button>) : <span className="search-empty">{searchLoading ? 'Searching reports…' : 'No matching synthetic reports'}</span>}</div>}
          </div>
          <span className="sim-badge"><span /> SIMULATION MODE</span>
          <div className="notification-wrap">
            <button className="icon-btn notification-btn" aria-label="Notifications" onClick={() => setNotificationsOpen(!notificationsOpen)}>
              <Bell size={17} />{data?.recent_alerts.length ? <i /> : null}
            </button>
            {notificationsOpen && <div className="notification-popover"><div className="popover-head">Recent alerts <button onClick={() => setNotificationsOpen(false)}><X size={14} /></button></div>
              {data?.recent_alerts.slice(0, 4).map(alert => <p key={alert.id}><AlertTriangle size={14} />{alert.message}</p>)}
              {!data?.recent_alerts.length && <p>No new alerts.</p>}
            </div>}
          </div>
          <div className="user-avatar">RO</div>
        </div>
      </header>
      <div className="page-content">
        {error && <div className="error-banner"><AlertTriangle size={16} />API connection unavailable: {error}. Start the backend with the README instructions.</div>}
        {!data && !error ? <div className="loading-state"><span className="spinner" />Loading synthetic surveillance data…</div> :
          <Routes>
            <Route path="/" element={<Overview onAdd={() => window.dispatchEvent(new Event('trace-one:add-report'))} />} />
            <Route path="/geo-intelligence" element={<GeoPage />} />
            <Route path="/relationships" element={<RelationshipsPage />} />
            <Route path="/missing-evidence" element={<MissingPage />} />
            <Route path="/explainability" element={<ExplainabilityPage />} />
            <Route path="/investigations" element={<InvestigationsPage />} />
            <Route path="/research-lab" element={<ResearchPage />} />
            <Route path="*" element={<Overview onAdd={() => window.dispatchEvent(new Event('trace-one:add-report'))} />} />
          </Routes>}
        <footer className="footer-note"><span>TRACE-ONE · SYNTHETIC RESEARCH ENVIRONMENT</span><span>Not a diagnostic or public-health decision system</span></footer>
      </div>
    </main>
    <button className="quick-add-float" onClick={() => window.dispatchEvent(new Event('trace-one:add-report'))} aria-label="Add report"><FilePlus2 size={18} /></button>
  </>
}

function PageHeading({ eyebrow, title, description, action }: { eyebrow: string; title: string; description: string; action?: ReactNode }) {
  return <div className="page-heading"><div><div className="eyebrow">{eyebrow}</div><h1>{title}</h1><p>{description}</p></div>{action}</div>
}

function SectionTitle({ title, note, action }: { title: string; note?: string; action?: ReactNode }) {
  return <div className="section-title"><div><h2>{title}</h2>{note && <span>{note}</span>}</div>{action}</div>
}

function GaugeRing({ value, label, color = '#f5b33d' }: { value: number; label: string; color?: string }) {
  const clampedValue = Math.min(100, Math.max(0, value))
  const radius = 43
  const circumference = 2 * Math.PI * radius
  return <div className="gauge-wrap" role="img" aria-label={`${label}: ${clampedValue}%`}>
    <svg className="gauge-ring" viewBox="0 0 104 104" aria-hidden="true">
      <circle className="gauge-track" cx="52" cy="52" r={radius} />
      <circle className="gauge-progress" cx="52" cy="52" r={radius} stroke={color}
        strokeDasharray={circumference} strokeDashoffset={circumference * (1 - clampedValue / 100)} />
    </svg>
    <div className="gauge-inner"><strong>{clampedValue}<small>%</small></strong><span>{label}</span></div>
  </div>
}

function Overview({ onAdd }: { onAdd: () => void }) {
  const { data } = useApp()
  const [mapCategory, setMapCategory] = useState('All categories')
  if (!data) return null
  const metrics = data.metrics
  const trend = data.activity.map(item => ({ ...item, day: new Date(`${item.day}T00:00:00`).toLocaleDateString('en', { month: 'short', day: 'numeric' }) }))
  const statuses = ['Open', 'Under Review', 'Escalated', 'Closed'].map(status => ({
    name: status, value: data.investigations.filter(item => item.status === status).length,
  }))
  const categories = Object.keys(categoryColors).map(category => ({
    name: category.replace(' Health', ''), value: data.events.filter(item => item.category === category).length,
    color: categoryColors[category],
  }))
  const filteredEvents = mapCategory === 'All categories' ? data.events : data.events.filter(item => item.category === mapCategory)
  const recentEvents = [...data.events].sort((a, b) => b.reported_at.localeCompare(a.reported_at)).slice(0, 5)
  const eventById = new Map(data.events.map(item => [item.id, item]))
  const recentLinks = [...data.relationships].sort((a, b) => {
    const timeFor = (link: Relationship) => Math.max(
      Date.parse(eventById.get(link.source)?.observed_at ?? ''),
      Date.parse(eventById.get(link.target)?.observed_at ?? ''),
    )
    return timeFor(b) - timeFor(a)
  }).slice(0, 5)
  const priorityRank: Record<string, number> = { Critical: 0, High: 1, Elevated: 2, Routine: 3 }
  const priorityInvestigations = [...data.investigations]
    .filter(item => item.status !== 'Closed')
    .sort((a, b) => Number(b.sla_breached) - Number(a.sla_breached) ||
      (priorityRank[a.priority] ?? 4) - (priorityRank[b.priority] ?? 4) || b.age_hours - a.age_hours)
    .slice(0, 5)
  return <div className="page-stack overview-page">
    <PageHeading eyebrow="ONE HEALTH SURVEILLANCE · SYNTHETIC DATA" title="Welcome to TRACE-ONE"
      description="Connecting the missing signals across human, animal and environmental health."
      action={<button className="btn btn-ghost" onClick={() => window.print()}><Printer size={15} /> Print report</button>} />
    <div className="metric-grid overview-metrics">
      <MetricCard animate label="Total reports" value={metrics.total_reports} note="Across 3 health domains" icon={FileText} tone="gold" />
      <MetricCard animate label="Linked event clusters" value={metrics.linked_clusters} note={`${metrics.suggested_links} suggested relationships`} icon={Network} tone="blue" />
      <MetricCard animate label="Open investigations" value={metrics.open_investigations} note="Requires human review" icon={ClipboardList} tone="green" />
      <MetricCard animate label="Overdue investigations" value={metrics.overdue_investigations} note="Beyond configured SLA" icon={Siren} tone="red" />
      <MetricCard animate label="Evidence completeness" value={metrics.evidence_completeness} suffix="%" note="Completeness, not risk" icon={ShieldCheck} tone="gold" />
      <MetricCard animate label="SLA compliance" value={metrics.sla_compliance} suffix="%" note="Within prototype target" icon={Gauge} tone="green" />
    </div>
    <div className="overview-grid">
      <section className="panel map-panel overview-map-panel"><SectionTitle title="One Health geo-intelligence" note="Detailed India GIS · state boundaries · synthetic observations"
        action={<div className="map-panel-actions"><select aria-label="Filter map by observation category" className="compact-select" value={mapCategory} onChange={event => setMapCategory(event.target.value)}>
          <option>All categories</option>{Object.keys(categoryColors).map(category => <option key={category}>{category}</option>)}</select>
          <Link className="text-link" to="/geo-intelligence">Open map <ArrowUpRight size={14} /></Link></div>} />
        <EventMap events={filteredEvents} compact />
        <div className="map-legend"><span><i className="dot animal" /> Animal health</span><span><i className="dot human" /> Human health</span>
          <span><i className="dot environment" /> Environmental health</span><span><i className="dot cluster" /> Potential cluster</span>
          <span><i className="state-boundary-key" /> State boundaries</span></div>
      </section>
      <section className="panel right-metrics">
        <SectionTitle title="Operational observability" note="Live metrics from the current synthetic dataset" />
        <div className="gauges"><GaugeRing value={metrics.evidence_completeness} label="Evidence completeness" /><GaugeRing value={metrics.sla_compliance} label="SLA compliance" color="#f5b33d" /></div>
        <div className="micro-stat"><span>Follow-up gaps detected</span><b>{metrics.missing_follow_ups}</b></div>
        <div className="micro-stat"><span>Suggested evidence links</span><b>{metrics.suggested_links}</b></div>
        <div className="callout"><ShieldCheck size={16} /><span>Missing information increases uncertainty and prompts follow-up. It does not increase estimated disease risk.</span></div>
      </section>
    </div>
    <div className="overview-analytics-grid">
      <section className="panel chart-panel"><SectionTitle title="Reporting activity" note="Synthetic report volume over a sample period" />
        <div className="chart-area"><ResponsiveContainer width="100%" height="100%"><AreaChart data={trend}>
          <defs><linearGradient id="reportFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#f5b33d" stopOpacity={0.28} /><stop offset="95%" stopColor="#f5b33d" stopOpacity={0} /></linearGradient></defs>
          <CartesianGrid stroke="#2b3035" vertical={false} /><XAxis dataKey="day" tick={{ fill: '#858c93', fontSize: 10 }} axisLine={false} tickLine={false} />
          <YAxis tick={{ fill: '#858c93', fontSize: 10 }} axisLine={false} tickLine={false} /><Tooltip contentStyle={{ background: '#191d21', border: '1px solid #343a40', borderRadius: 8 }} />
          <Area isAnimationActive type="monotone" dataKey="reports" stroke="#f5b33d" fill="url(#reportFill)" strokeWidth={2} activeDot={{ r: 5, fill: '#ffd16a', stroke: '#f5b33d', strokeWidth: 3 }} />
          <Line isAnimationActive type="monotone" dataKey="linked" stroke="#65b981" strokeWidth={2} dot={false} activeDot={{ r: 4, fill: '#65b981', stroke: '#d3ffe0' }} />
        </AreaChart></ResponsiveContainer></div>
        <div className="chart-legend"><span><i className="legend-line gold" /> Reports</span><span><i className="legend-line green" /> Suggested links</span></div>
      </section>
      <section className="panel status-panel category-chart-panel"><SectionTitle title="Observation categories" note={`${data.events.length} synthetic records`} />
        {categories.some(item => item.value > 0) ? <>
          <div className="status-chart"><ResponsiveContainer width="100%" height="100%"><PieChart><Pie data={categories} dataKey="value" nameKey="name" innerRadius={54} outerRadius={76} paddingAngle={4} stroke="none" isAnimationActive>
            {categories.map(entry => <Cell key={entry.name} fill={entry.color} />)}</Pie>
            <Tooltip contentStyle={{ background: '#191d21', border: '1px solid #343a40', borderRadius: 8 }} /></PieChart></ResponsiveContainer>
            <div className="donut-label"><b>{data.events.length}</b><span>Observations</span></div></div>
          <div className="status-legend">{categories.map(item => <div key={item.name}><span><i style={{ background: item.color }} />{item.name}</span><b>{item.value}</b></div>)}</div>
        </> : <EmptyState text="No observations available for category analysis." />}
      </section>
      <section className="panel status-panel"><SectionTitle title="Investigation status" note="Current synthetic workload" />
        <div className="status-chart"><ResponsiveContainer width="100%" height="100%"><PieChart><Pie data={statuses} dataKey="value" nameKey="name" innerRadius={56} outerRadius={76} paddingAngle={4} stroke="none">
          {statuses.map((entry, index) => <Cell key={entry.name} fill={['#f5b33d', '#60a5fa', '#f16b5b', '#65b981'][index]} />)}</Pie>
          <Tooltip contentStyle={{ background: '#191d21', border: '1px solid #343a40', borderRadius: 8 }} /></PieChart></ResponsiveContainer>
          <div className="donut-label"><b>{data.investigations.length}</b><span>Total cases</span></div></div>
        <div className="status-legend">{statuses.map((item, index) => <div key={item.name}><span><i style={{ background: ['#f5b33d', '#60a5fa', '#f16b5b', '#65b981'][index] }} />{item.name}</span><b>{item.value}</b></div>)}</div>
      </section>
    </div>
    <div className="overview-activity-grid">
      <section className="panel activity-panel"><SectionTitle title="Recent observations" note="Latest synthetic reports"
        action={<Link className="text-link" to="/geo-intelligence">Explore <ArrowUpRight size={14} /></Link>} />
        {recentEvents.length ? <div className="activity-list">{recentEvents.map(item => <div className="activity-row" key={item.id}>
          <span className={`activity-category activity-${item.category.startsWith('Animal') ? 'animal' : item.category.startsWith('Human') ? 'human' : 'environment'}`} />
          <div className="activity-main"><b>{item.id} <span>· {item.location}</span></b><small>{item.observation_type} · {item.category}</small></div>
          <time>{new Date(item.reported_at).toLocaleDateString('en', { month: 'short', day: 'numeric' })}</time></div>)}</div> : <EmptyState text="No observations are available." />}
      </section>
      <section className="panel activity-panel"><SectionTitle title="Recently suggested links" note="Candidates for investigator review"
        action={<Link className="text-link" to="/relationships">Review links <ArrowUpRight size={14} /></Link>} />
        {recentLinks.length ? <div className="activity-list">{recentLinks.map(item => <div className="activity-row" key={`${item.source}-${item.target}`}>
          <span className="link-spark"><Network size={14} /></span><div className="activity-main"><b>{item.source} <span>↔ {item.target}</span></b>
            <small>{item.distance_km} km apart · {Math.round(item.temporal_similarity * 100)}% temporal match</small></div>
          <span className="score-pill">{Math.round(item.score * 100)}</span></div>)}</div> : <EmptyState text="No candidate links are available." />}
      </section>
      <section className="panel activity-panel"><SectionTitle title="Follow-up priorities" note="Overdue and higher-priority investigations"
        action={<Link className="text-link" to="/investigations">Open register <ArrowUpRight size={14} /></Link>} />
        {priorityInvestigations.length ? <div className="activity-list">{priorityInvestigations.map(item => <div className="activity-row" key={item.id}>
          <span className={`priority-mark ${item.sla_breached ? 'priority-mark-overdue' : ''}`}><Siren size={14} /></span>
          <div className="activity-main"><b>{item.id} <span>· {item.location}</span></b><small>{item.event_id} · {item.age_hours}h old</small></div>
          <span className={`priority-pill ${item.priority === 'Critical' || item.priority === 'High' ? 'priority-high' : 'priority-elevated'}`}>{item.sla_breached ? 'Overdue' : item.priority}</span>
        </div>)}</div> : <EmptyState text="No open investigations need follow-up." />}
      </section>
      <section className="panel activity-panel alerts-panel"><SectionTitle title="Missing evidence alerts" note="Information gaps for follow-up"
        action={<Link className="text-link" to="/missing-evidence">View gaps <ArrowUpRight size={14} /></Link>} />
        <div className="activity-list">{data.recent_alerts.length ? data.recent_alerts.slice(0, 5).map(alert => <div className="activity-row" key={alert.id}>
          <span className="alert-icon"><AlertTriangle size={14} /></span><div className="activity-main"><b>{alert.id}</b><small>{alert.message}</small></div>
          <span className="priority-pill priority-elevated">Follow up</span></div>) : <EmptyState text="No missing evidence alerts." />}</div>
      </section>
    </div>
    <div className="quick-actions">
      <div><h3>Quick actions</h3><span>Continue your analysis</span></div>
      <button className="btn btn-primary" onClick={onAdd}><FilePlus2 size={15} /> Add health report</button>
      <Link className="btn btn-ghost" to="/research-lab"><FlaskConical size={15} /> Run simulation</Link>
      <Link className="btn btn-ghost" to="/investigations"><ClipboardList size={15} /> View investigations</Link>
      <a className="btn btn-ghost" href={`${API}/exports/events.csv`}><Download size={15} /> Export reports</a>
    </div>
  </div>
}

function EventMap({ events, compact = false, onPick }: { events: EventRecord[]; compact?: boolean; onPick?: (event: EventRecord) => void }) {
  const [tileStatus, setTileStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [tileAttempt, setTileAttempt] = useState(0)
  const [stateData, setStateData] = useState<GeoJsonObject | null>(null)
  const [stateStatus, setStateStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [stateError, setStateError] = useState('')
  const [stateAttempt, setStateAttempt] = useState(0)
  const [selectedState, setSelectedState] = useState<string | null>(null)
  const selectedStateRef = useRef<string | null>(null)
  const tileFailures = useRef(0)
  const mappableEvents = events.filter(event =>
    Number.isFinite(event.latitude) && Math.abs(event.latitude) <= 90 &&
    Number.isFinite(event.longitude) && Math.abs(event.longitude) <= 180)

  useEffect(() => {
    const controller = new AbortController()
    setStateStatus('loading')
    setStateError('')
    fetch('/data/india-states.geojson', { signal: controller.signal })
      .then(response => {
        if (!response.ok) throw new Error(`Boundary data request failed (${response.status})`)
        return response.json() as Promise<GeoJsonObject>
      })
      .then(data => {
        setStateData(data)
        setStateStatus('ready')
      })
      .catch(error => {
        if (error instanceof DOMException && error.name === 'AbortError') return
        setStateData(null)
        setStateError(error instanceof Error ? error.message : 'Boundary data could not be loaded')
        setStateStatus('error')
      })
    return () => controller.abort()
  }, [stateAttempt])

  useEffect(() => {
    selectedStateRef.current = selectedState
  }, [selectedState])

  const tileHandlers = {
    load: () => setTileStatus(tileFailures.current ? 'error' : 'ready'),
    tileerror: () => {
      tileFailures.current += 1
      setTileStatus('error')
    },
  }
  const retryTiles = () => {
    tileFailures.current = 0
    setTileStatus('loading')
    setTileAttempt(attempt => attempt + 1)
  }

  const stateCount = stateData && 'features' in stateData && Array.isArray(stateData.features)
    ? stateData.features.length : 0
  const baseAttribution = 'Tiles &copy; Esri, HERE, Garmin, &copy; OpenStreetMap contributors, and the GIS user community'
  const referenceAttribution = 'Reference data &copy; Esri, Garmin, USGS, NPS'
  const transportationAttribution = 'Transportation data &copy; Esri, HERE, Garmin, OpenStreetMap contributors'
  const boundaryAttribution = 'State boundaries: <a href="https://www.geoboundaries.org/">geoBoundaries</a> / DataMeet India, <a href="https://creativecommons.org/licenses/by/2.5/in/">CC BY 2.5 IN</a> (2011)'

  return <div className={`map-frame ${compact ? 'compact-map-frame' : ''}`}>
    <MapContainer center={[22.4, 79.5]} zoom={compact ? 5 : 6} maxBounds={[[6.5, 67.5], [36, 98.5]]} maxBoundsViscosity={1}
      scrollWheelZoom className={`event-map ${compact ? 'compact-map' : ''}`}>
      <LayersControl position="topright">
        <LayersControl.BaseLayer checked name="Dark intelligence · Esri">
          <LayerGroup>
            <TileLayer key={`dark-base-${tileAttempt}`}
              attribution={baseAttribution}
              url="https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}"
              eventHandlers={tileHandlers} />
          </LayerGroup>
        </LayersControl.BaseLayer>
        <LayersControl.BaseLayer name="Standard geographic · Esri">
          <TileLayer key={`topographic-${tileAttempt}`}
            attribution="Sources: Esri, HERE, Garmin, Intermap, increment P Corp., GEBCO, USGS, FAO, NPS, NRCAN, GeoBase, IGN, Kadaster NL, Ordnance Survey, Esri Japan, METI, Esri China (Hong Kong), OpenStreetMap contributors, and the GIS User Community"
            url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}"
            eventHandlers={tileHandlers} />
        </LayersControl.BaseLayer>
        <LayersControl.Overlay checked name="Roads, water & place references">
          <TileLayer key={`reference-${tileAttempt}`} attribution={referenceAttribution}
            url="https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Reference_Overlay/MapServer/tile/{z}/{y}/{x}"
            opacity={0.88} eventHandlers={tileHandlers} />
        </LayersControl.Overlay>
        <LayersControl.Overlay checked name="Roads & highways">
          <TileLayer key={`transportation-${tileAttempt}`} attribution={transportationAttribution}
            url="https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}"
            opacity={0.72} eventHandlers={tileHandlers} />
        </LayersControl.Overlay>
        <LayersControl.Overlay checked name="India state boundaries · 2011">
          {stateData ? <GeoJSON data={stateData} attribution={boundaryAttribution}
            style={feature => {
              const name = typeof feature?.properties?.shapeName === 'string' ? feature.properties.shapeName : ''
              const selected = name === selectedState
              return {
                color: selected ? '#ffd16a' : '#f5b33d',
                weight: selected ? 2.4 : 1.1,
                opacity: selected ? 1 : 0.78,
                fillColor: selected ? '#f5b33d' : '#d9912b',
                fillOpacity: selected ? 0.2 : 0.045,
              }
            }}
            onEachFeature={(feature, layer) => {
              const name = typeof feature.properties?.shapeName === 'string' ? feature.properties.shapeName : 'India state/UT'
              if (!(layer instanceof LeafletPath)) return
              layer.bindTooltip(name, { permanent: true, direction: 'center', className: 'state-name-label', opacity: 0.92 })
              layer.bindPopup(`<strong>${name}</strong><br/>Administrative boundary · 2011 dataset`)
              layer.on('mouseover', () => layer.setStyle({ color: '#ffd16a', weight: 2, fillOpacity: 0.16 }))
              layer.on('mouseout', () => {
                const selected = selectedStateRef.current === name
                layer.setStyle({
                  color: selected ? '#ffd16a' : '#f5b33d',
                  weight: selected ? 2.4 : 1.1,
                  opacity: selected ? 1 : 0.78,
                  fillColor: selected ? '#f5b33d' : '#d9912b',
                  fillOpacity: selected ? 0.2 : 0.045,
                })
              })
              layer.on('click', () => {
                selectedStateRef.current = name
                setSelectedState(name)
              })
            }} /> : <LayerGroup />}
        </LayersControl.Overlay>
        <LayersControl.Overlay checked name="Synthetic observations">
          <Pane name="synthetic-observation-markers" style={{ zIndex: 650 }}>
            <LayerGroup>
              {mappableEvents.map(event => {
                const markerTone = event.category.startsWith('Animal') ? 'animal'
                  : event.category.startsWith('Human') ? 'human' : 'environment'
                return <CircleMarker key={event.id} center={[event.latitude, event.longitude]}
                  radius={event.cluster_id ? 7 : 5}
                  pathOptions={{
                    color: categoryColors[event.category] || '#f5b33d',
                    fillColor: categoryColors[event.category] || '#f5b33d',
                    fillOpacity: 0.86, weight: 1.5, className: `map-marker marker-${markerTone}${event.cluster_id ? ' marker-cluster' : ''}`,
                  }}
                  eventHandlers={{ click: () => onPick?.(event) }}>
                  <Popup><div className="map-popup"><b>{event.id} · {event.location}</b><span>{event.category}</span>
                    <span>{event.observation_type}</span><span>Observed: {new Date(event.observed_at).toLocaleString('en')}</span>
                    <span>Source: {event.source_type}</span><span>Follow-up: {event.follow_up}</span>
                    <small>Synthetic demonstration observation</small></div></Popup>
                </CircleMarker>
              })}
            </LayerGroup>
          </Pane>
        </LayersControl.Overlay>
      </LayersControl>
    </MapContainer>
    <div className="map-live-status" aria-live="polite">
      {tileStatus === 'loading' && <span className="map-state map-state-loading"><span className="spinner small" /> Loading GIS map layers</span>}
      {tileStatus === 'ready' && <span className="map-state map-state-ready"><span className="status-dot" /> GIS tiles loaded · synthetic data</span>}
      {tileStatus === 'error' && <span className="map-state map-state-error"><AlertTriangle size={13} /> Map tile request failed
        <button type="button" className="map-retry" onClick={retryTiles}>Retry</button></span>}
      {stateStatus === 'loading' && <span className="map-state map-state-loading"><span className="spinner small" /> Loading India state boundaries</span>}
      {stateStatus === 'ready' && <span className="map-state map-state-ready"><span className="state-boundary-key" /> {stateCount} state/UT boundaries · DataMeet India</span>}
      {stateStatus === 'error' && <span className="map-state map-state-error"><AlertTriangle size={13} /> State boundaries unavailable
        <button type="button" className="map-retry" title={stateError} onClick={() => setStateAttempt(attempt => attempt + 1)}>Retry</button></span>}
      {!mappableEvents.length && <span className="map-state map-state-empty"><CircleHelp size={13} /> No observations with valid coordinates</span>}
    </div>
  </div>
}

function GeoPage() {
  const { data } = useApp()
  const location = useLocation()
  const navigate = useNavigate()
  const [category, setCategory] = useState('All categories')
  const [region, setRegion] = useState('All regions')
  const [source, setSource] = useState('All sources')
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [selected, setSelected] = useState<EventRecord | null>(null)
  useEffect(() => {
    const reportId = new URLSearchParams(location.search).get('report')
    if (!reportId || !data) return
    const report = data.events.find(item => item.id === reportId)
    if (report) setSelected(report)
    navigate('/geo-intelligence', { replace: true })
  }, [data, location.search, navigate])
  if (!data) return null
  const filtered = data.events.filter(item =>
    (category === 'All categories' || item.category === category) &&
    (region === 'All regions' || item.location === region) &&
    (source === 'All sources' || item.source_type === source) &&
    (!startDate || item.observed_at.slice(0, 10) >= startDate) &&
    (!endDate || item.observed_at.slice(0, 10) <= endDate))
  const regions = [...new Set(data.events.map(item => item.location))].sort()
  const sources = [...new Set(data.events.map(item => item.source_type))].sort()
  return <div className="page-stack geo-page">
    <PageHeading eyebrow="SPATIAL SURVEILLANCE" title="Geo-intelligence" description="Explore synthetic One Health observations and their regional context." action={<span className="synthetic-tag"><span /> Synthetic demonstration data</span>} />
    <div className="filter-bar">
      <label><SlidersHorizontal size={15} /> Filters</label><select value={category} onChange={event => setCategory(event.target.value)}><option>All categories</option>{Object.keys(categoryColors).map(item => <option key={item}>{item}</option>)}</select>
      <select value={region} onChange={event => setRegion(event.target.value)}><option>All regions</option>{regions.map(item => <option key={item}>{item}</option>)}</select>
      <select value={source} onChange={event => setSource(event.target.value)}><option>All sources</option>{sources.map(item => <option key={item}>{item}</option>)}</select>
      <input aria-label="Start date" type="date" value={startDate} onChange={event => setStartDate(event.target.value)} />
      <input aria-label="End date" type="date" value={endDate} onChange={event => setEndDate(event.target.value)} />
      <span className="filter-result">{filtered.length} observations</span>
      <button className="btn btn-small btn-ghost" onClick={() => { setCategory('All categories'); setRegion('All regions'); setSource('All sources'); setStartDate(''); setEndDate('') }}>Reset</button>
    </div>
    <div className="geo-layout">
      <section className="panel geo-map-panel"><SectionTitle title="India · regional observations" note="Esri GIS layers · DataMeet India / geoBoundaries boundaries · synthetic locations only" />
        <EventMap events={filtered} onPick={setSelected} />
        <div className="map-legend"><span><i className="dot animal" /> Animal health</span><span><i className="dot human" /> Human health</span><span><i className="dot environment" /> Environmental health</span></div>
      </section>
      <section className="panel location-panel"><SectionTitle title={selected ? selected.location : 'Regional overview'} note={selected ? selected.id : `${regions.length} demonstration regions`} />
        {selected ? <div className="detail-list"><Detail label="Event category" value={selected.category} /><Detail label="Observation" value={selected.observation_type} />
          <Detail label="Observed" value={new Date(selected.observed_at).toLocaleString()} /><Detail label="Source type" value={selected.source_type} />
          <Detail label="Follow-up" value={selected.follow_up} /><Detail label="Relationship" value={selected.cluster_id ? 'Potential cluster · suggested' : 'No cluster assigned'} />
          <Detail label="Evidence gaps" value={selected.missing_fields.length ? selected.missing_fields.join(', ') : 'None recorded'} />
          <button className="btn btn-ghost full-width" onClick={() => { setSelected(null); navigate('/geo-intelligence', { replace: true }) }}>Back to regional overview</button></div> :
          <><div className="region-count-list">{data.regional_counts.map((item, index) => <button key={item.name} className="region-count" onClick={() => setRegion(item.name)}>
            <span className="region-rank">{String(index + 1).padStart(2, '0')}</span><span>{item.name}</span><b>{item.count}</b><span className="region-bar"><i style={{ width: `${Math.min(100, item.count / Math.max(...data.regional_counts.map(row => row.count)) * 100)}%` }} /></span>
          </button>)}</div><div className="callout"><CircleHelp size={15} /><span>Markers represent synthetic demonstration observations, not real outbreak locations.</span></div></>}
      </section>
    </div>
  </div>
}

function RelationshipsPage() {
  const { data } = useApp()
  const [selected, setSelected] = useState<Relationship | null>(null)
  if (!data) return null
  const nodes = data.events.slice(0, 15)
  const links = data.relationships.filter(edge => nodes.some(item => item.id === edge.source) && nodes.some(item => item.id === edge.target)).slice(0, 32)
  const centerX = 380, centerY = 225, rx = 275, ry = 165
  const positions = new Map(nodes.map((node, index) => [node.id, { x: centerX + rx * Math.cos(index * 2 * Math.PI / nodes.length), y: centerY + ry * Math.sin(index * 2 * Math.PI / nodes.length) }]))
  return <div className="page-stack relationship-page">
    <PageHeading eyebrow="EVIDENCE LINKING" title="Event relationship engine" description="Transparent, spatiotemporal candidate links for human review—not transmission claims."
      action={<span className="status-chip"><span className="pulse-dot" /> Rule-based engine active</span>} />
    <div className="relationship-layout">
      <section className="panel graph-panel"><SectionTitle title="Candidate relationship network" note={`${nodes.length} reports · ${links.length} displayed suggested links`} />
        <div className="graph-canvas"><svg viewBox="0 0 760 450" role="img" aria-label="Suggested event relationship network">
          {links.map(edge => {
            const a = positions.get(edge.source), b = positions.get(edge.target)
            if (!a || !b) return null
            return <line key={`${edge.source}-${edge.target}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y}
              className={`graph-edge ${edge.score > 0.7 ? 'edge-strong' : ''}`} strokeWidth={Math.max(0.7, edge.score * 2)}
              onClick={() => setSelected(edge)} aria-label={`Relationship ${edge.source} to ${edge.target}`} />
          })}
          {nodes.map(node => {
            const point = positions.get(node.id)!
            return <g key={node.id} className="graph-node" onClick={() => setSelected(links.find(edge => edge.source === node.id || edge.target === node.id) || null)}>
              <circle cx={point.x} cy={point.y} r="10" fill={categoryColors[node.category]} /><text x={point.x} y={point.y + 25} textAnchor="middle">{node.id}</text>
            </g>
          })}
        </svg><div className="graph-legend"><span><i className="dot animal" />Animal</span><span><i className="dot human" />Human</span><span><i className="dot environment" />Environment</span><span><i className="legend-line gold" />Suggested edge · select for explanation</span></div></div>
      </section>
      <section className="panel relationship-detail"><SectionTitle title="Link explanation" note="Evidence details" />
        {selected ? <><div className="link-score"><div><span>Relationship score</span><b>{Math.round(selected.score * 100)}<small>/100</small></b></div><span className="status-chip">Suggested · review required</span></div>
          <div className="detail-list"><Detail label="Reports" value={`${selected.source} ↔ ${selected.target}`} /><Detail label="Temporal similarity" value={`${Math.round(selected.temporal_similarity * 100)}%`} />
            <Detail label="Geographic similarity" value={`${Math.round(selected.geographic_similarity * 100)}% · ${selected.distance_km} km`} /><Detail label="Shared attributes" value={selected.shared_attributes.join(', ') || 'No shared location'} />
            <Detail label="Evidence gaps" value={selected.missing_evidence.join(', ') || 'None identified'} />
            <div className="explanation-box">{selected.explanation.map(item => <p key={item}><Check size={14} />{item}</p>)}</div>
          </div></> : <EmptyState text="Select a relationship edge to see why these reports were linked." />}
        <div className="callout"><ShieldCheck size={15} /><span>Algorithmic links are suggestions only. Human review is required; links do not establish transmission or causation.</span></div>
      </section>
    </div>
    <section className="panel"><SectionTitle title="Highest-scoring suggested links" note="Score combines time, location, shared attributes, source reliability and completeness" />
      <div className="table-scroll"><table><thead><tr><th>Report pair</th><th>Location distance</th><th>Temporal match</th><th>Score</th><th>Evidence gaps</th><th>Status</th></tr></thead>
        <tbody>{data.relationships.slice(0, 10).map(edge => <tr key={`${edge.source}-${edge.target}`} onClick={() => setSelected(edge)} className="clickable-row">
          <td className="bold-cell">{edge.source} ↔ {edge.target}</td><td>{edge.distance_km} km</td><td>{Math.round(edge.temporal_similarity * 100)}%</td>
          <td><ScoreBar value={edge.score} /></td><td>{edge.missing_evidence.length ? edge.missing_evidence.join(', ') : '—'}</td><td><span className="status-pill status-review">Suggested</span></td></tr>)}</tbody></table></div>
    </section>
  </div>
}

function MissingPage() {
  const { data } = useApp()
  const [items, setItems] = useState<MissingWorkItem[]>([])
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [loadError, setLoadError] = useState('')
  const [retry, setRetry] = useState(0)
  const [search, setSearch] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('All categories')
  const [priorityFilter, setPriorityFilter] = useState('All priorities')
  const [statusFilter, setStatusFilter] = useState('All statuses')
  const [sortKey, setSortKey] = useState<'record_id' | 'field' | 'category' | 'reported_at' | 'status' | 'priority' | 'task_id'>('record_id')
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('asc')
  useEffect(() => {
    const controller = new AbortController()
    setLoadState('loading')
    setLoadError('')
    void request<MissingWorkItem[]>('/missing-work-queue', { signal: controller.signal })
      .then(result => { setItems(result); setLoadState('ready') })
      .catch(error => {
      if (controller.signal.aborted) return
      setItems([])
      setLoadError(error instanceof Error ? error.message : 'Unable to load evidence work items.')
      setLoadState('error')
    })
    return () => controller.abort()
  }, [data?.metrics.total_reports, retry])
  const evidenceItems = items.filter(item => item.work_item_type === 'Evidence gap')
  const activeEvidenceItems = evidenceItems.filter(item => item.is_active)
  const uniqueActiveRecords = new Set(activeEvidenceItems.map(item => item.record_id)).size
  const delayedItems = items.filter(item => item.work_item_type === 'Reporting delay')
  const duplicateItems = items.filter(item => item.work_item_type === 'Possible duplicate')
  const categories = [...new Set(items.map(item => item.category))].sort()
  const searchable = (item: MissingWorkItem) => [
    item.work_item_id, item.record_id, item.event_id, item.field, item.category, item.location,
    item.status, item.priority, item.task_id ?? '', item.action,
  ].join(' ').toLocaleLowerCase()
  const filteredItems = items.filter(item =>
    (!search.trim() || searchable(item).includes(search.trim().toLocaleLowerCase())) &&
    (categoryFilter === 'All categories' || item.category === categoryFilter) &&
    (priorityFilter === 'All priorities' || item.priority === priorityFilter) &&
    (statusFilter === 'All statuses' ||
      (statusFilter === 'Active' ? item.is_active : item.status === statusFilter)))
  const visible = filteredItems.sort((first, second) => {
    const firstValue = first[sortKey] ?? ''
    const secondValue = second[sortKey] ?? ''
    const comparison = sortKey === 'reported_at'
      ? (Date.parse(String(firstValue)) || 0) - (Date.parse(String(secondValue)) || 0)
      : String(firstValue).localeCompare(String(secondValue), 'en', { numeric: true, sensitivity: 'base' })
    return sortDirection === 'asc' ? comparison : -comparison
  })
  const resetFilters = () => {
    setSearch('')
    setCategoryFilter('All categories')
    setPriorityFilter('All priorities')
    setStatusFilter('All statuses')
    setSortKey('record_id')
    setSortDirection('asc')
  }
  const sortBy = (key: typeof sortKey) => {
    if (sortKey === key) setSortDirection(direction => direction === 'asc' ? 'desc' : 'asc')
    else { setSortKey(key); setSortDirection('asc') }
  }
  const sortLabel = (label: string, key: typeof sortKey) => (
    <button className="queue-sort-button" type="button" onClick={() => sortBy(key)}
      aria-label={`Sort by ${label}${sortKey === key ? `, currently ${sortDirection}ending` : ''}`}>
      {label}<span aria-hidden="true">{sortKey === key ? (sortDirection === 'asc' ? ' ↑' : ' ↓') : ' ↕'}</span>
    </button>
  )
  const counts = ['High', 'Elevated'].map(priority => activeEvidenceItems.filter(item => item.priority === priority).length)
  const followUpCount = activeEvidenceItems.filter(item => item.field_key === 'follow_up').length
  const sourceDetailCount = activeEvidenceItems.filter(item => item.field_key === 'source_detail').length
  const locationPrecisionCount = activeEvidenceItems.filter(item => item.field_key === 'location_precision').length
  const maxCategoryCount = Math.max(1, followUpCount, sourceDetailCount, locationPrecisionCount)
  const exportParams = new URLSearchParams()
  if (categoryFilter !== 'All categories') exportParams.set('category', categoryFilter)
  if (priorityFilter !== 'All priorities') exportParams.set('priority', priorityFilter)
  if (statusFilter !== 'All statuses') exportParams.set('status', statusFilter)
  if (search.trim()) exportParams.set('search', search.trim())
  const queueExportQuery = exportParams.toString()
  const queueExportHref = `${API}/exports/missing.csv${queueExportQuery ? `?${queueExportQuery}` : ''}`
  return <div className="page-stack missing-page">
    <PageHeading eyebrow="OBSERVABILITY & DATA QUALITY" title="Missing evidence intelligence" description="Find information gaps, understand their impact, and direct follow-up work without treating missingness as risk." action={<a className="btn btn-ghost" href={queueExportHref}><Download size={15} /> Export gaps</a>} />
    {loadError && <div className="error-banner"><AlertTriangle size={15} />Evidence work queue unavailable: {loadError}<button className="table-action" onClick={() => setRetry(value => value + 1)}>Retry</button></div>}
    <div className="metric-grid three">
      <MetricCard label="Active evidence-gap items" value={loadState === 'ready' ? activeEvidenceItems.length : '—'} note="Closed gap history is not active work" icon={CircleHelp} tone="gold" />
      <MetricCard label="Unique affected records" value={loadState === 'ready' ? uniqueActiveRecords : '—'} note="Active evidence gaps only" icon={ClipboardList} tone="blue" />
      <MetricCard label="Reporting-delay items" value={loadState === 'ready' ? delayedItems.filter(item => item.is_active).length : '—'} note="Counted separately from evidence gaps" icon={Activity} tone="red" />
    </div>
    <div className="missing-overview">
      <section className="panel completeness-panel"><SectionTitle title="Evidence completeness" note="Observed fields present in the synthetic dataset" />
        <div className="completeness-main"><GaugeRing value={data?.metrics.evidence_completeness ?? 0} label="Complete records" /><div>
          <h3>Information gaps create uncertainty</h3><p>TRACE-ONE records what is unknown, lowers observability and recommends follow-up. It does not infer a higher disease risk from missing values.</p>
          <div className="gap-count"><span>High-priority follow-up fields</span><b>{counts[0]}</b></div><div className="gap-count"><span>Other data-quality gaps</span><b>{counts[1]}</b></div></div></div>
      </section>
      <section className="panel"><SectionTitle title="Gap categories" note="Counts by missing evidence field" />
        <div className="gap-bars"><div><span>Follow-up not recorded</span><b>{followUpCount}</b><i><em style={{ width: `${followUpCount / maxCategoryCount * 100}%` }} /></i></div>
          <div><span>Source detail incomplete</span><b>{sourceDetailCount}</b><i><em style={{ width: `${sourceDetailCount / maxCategoryCount * 100}%` }} /></i></div>
          <div><span>Location precision incomplete</span><b>{locationPrecisionCount}</b><i><em style={{ width: `${locationPrecisionCount / maxCategoryCount * 100}%` }} /></i></div></div>
        <div className="gap-count"><span>Possible duplicate reviews</span><b>{loadState === 'ready' ? duplicateItems.filter(item => item.is_active).length : '—'}</b></div>
        <div className="callout"><AlertTriangle size={15} /><span>All records and gaps shown are synthetic. Suggested actions are review prompts, not clinical advice.</span></div>
      </section>
    </div>
    <section className="panel"><SectionTitle title="Evidence and data-quality work queue"
      note={`${visible.length} visible · ${evidenceItems.length} evidence-gap items · ${new Set(evidenceItems.map(item => item.record_id)).size} unique affected records · ${delayedItems.length} delays tracked separately`}
      action={<a className="btn btn-small btn-ghost" href={queueExportHref}><Download size={14} /> Export filtered data</a>} />
      <div className="queue-controls">
        <label className="queue-search"><Search size={14} /><input aria-label="Search missing-evidence queue" value={search}
          onChange={event => setSearch(event.target.value)} placeholder="Search records, gaps, regions, tasks…" /></label>
        <select aria-label="Filter by category" className="compact-select" value={categoryFilter} onChange={event => setCategoryFilter(event.target.value)}>
          <option>All categories</option>{categories.map(category => <option key={category}>{category}</option>)}
        </select>
        <select aria-label="Filter by priority" className="compact-select" value={priorityFilter} onChange={event => setPriorityFilter(event.target.value)}>
          <option>All priorities</option><option>High</option><option>Elevated</option>
        </select>
        <select aria-label="Filter by status" className="compact-select" value={statusFilter} onChange={event => setStatusFilter(event.target.value)}>
          <option>All statuses</option><option>Active</option><option>Open</option><option>Under Review</option><option>Escalated</option><option>Closed</option>
        </select>
        <button className="btn btn-small btn-ghost" type="button" onClick={resetFilters}>Reset filters</button>
      </div>
      <div className="table-scroll"><table><thead><tr>
        <th>{sortLabel('Record', 'record_id')}</th><th>{sortLabel('Missing field', 'field')}</th>
        <th>{sortLabel('Category / region', 'category')}</th><th>{sortLabel('Reported', 'reported_at')}</th>
        <th>{sortLabel('Assigned task', 'task_id')}</th><th>{sortLabel('Status', 'status')}</th>
        <th>{sortLabel('Priority', 'priority')}</th><th>Suggested action</th></tr></thead>
        <tbody>{loadState === 'loading' && <tr><td colSpan={8}><div className="loading-state"><span className="spinner small" />Loading evidence work queue…</div></td></tr>}
          {loadState === 'ready' && visible.map(item => <tr key={item.work_item_id}>
            <td className="bold-cell">{item.record_id}<small className="cell-sub">{item.work_item_type}</small></td>
            <td>{item.field}<small className="cell-sub">{item.work_item_id}</small></td>
            <td>{item.category}<small className="cell-sub">{item.location}</small></td>
            <td>{item.reported_at ? <>{new Date(item.reported_at).toLocaleDateString('en')} {item.reported_at_future && <small className="future-timestamp">Future-dated · synthetic</small>}</> : '—'}</td>
            <td>{item.task_id ? <><b>{item.task_id}</b><small className="cell-sub">{item.task_assignment === 'investigation' ? 'Linked investigation' : item.task_assignment}</small></> : <span className="muted-copy">Closed · no active task</span>}</td>
            <td><span className={`status-pill status-${item.status.toLowerCase().replace(/ /g, '-')}`}>{item.status}</span></td>
            <td><span className={`priority-pill ${item.priority === 'High' ? 'priority-high' : 'priority-elevated'}`}>{item.priority}</span></td>
            <td>{item.action}</td>
          </tr>)}
          {loadState === 'ready' && !visible.length && <tr><td colSpan={8}><EmptyState text="No work items match these search and filter settings." /></td></tr>}</tbody></table></div>
    </section>
  </div>
}

function ExplainabilityPage() {
  const { data } = useApp()
  const [selected, setSelected] = useState<Relationship | null>(null)
  const item = selected ?? data?.relationships[0]
  if (!data) return null
  if (!item) return <div className="page-stack explainability-page">
    <PageHeading eyebrow="TRANSPARENT ANALYSIS" title="Uncertainty & evidence" description="Inspect the evidence that supports or limits a suggested relationship. Scores are not calibrated probabilities." />
    <section className="panel"><EmptyState text="No suggested relationships are available for review." /></section>
  </div>
  const breakdown = [
    { label: 'Temporal similarity', value: item.temporal_similarity, color: '#f5b33d' },
    { label: 'Geographic proximity', value: item.geographic_similarity, color: '#60a5fa' },
    { label: 'Source reliability', value: item.source_reliability, color: '#65b981' },
    { label: 'Evidence completeness', value: item.evidence_completeness, color: '#d9912b' },
  ]
  return <div className="page-stack explainability-page">
    <PageHeading eyebrow="TRANSPARENT ANALYSIS" title="Uncertainty & evidence" description="Inspect the evidence that supports or limits a suggested relationship. Scores are not calibrated probabilities." />
    <div className="explain-layout">
      <section className="panel"><SectionTitle title="Relationship comparison" note="Choose a candidate pair for review" />
        <div className="candidate-list">{data.relationships.slice(0, 12).map(edge => <button key={`${edge.source}-${edge.target}`} className={`candidate-item ${edge.source === item.source && edge.target === item.target ? 'candidate-active' : ''}`} onClick={() => setSelected(edge)}>
          <span className="candidate-pair">{edge.source} <b>↔</b> {edge.target}</span><span className="candidate-place">{edge.shared_attributes[0] || `${edge.distance_km} km apart`}</span><span className="candidate-score">{Math.round(edge.score * 100)}</span>
        </button>)}</div>
      </section>
      <section className="panel evidence-panel"><SectionTitle title="Evidence breakdown" note={`${item.source} linked with ${item.target}`} action={<span className="status-pill status-review">Suggested · unreviewed</span>} />
        <div className="score-summary"><div className="score-orb">{Math.round(item.score * 100)}<small>score</small></div><div><h3>Relationship score</h3><p>Weighted evidence indicator. Not a probability and not evidence of disease transmission.</p></div></div>
        <div className="evidence-bars">{breakdown.map(row => <div className="evidence-row" key={row.label}><span>{row.label}</span><div className="evidence-track"><i style={{ width: `${row.value * 100}%`, background: row.color }} /></div><b>{Math.round(row.value * 100)}%</b></div>)}</div>
        <div className="evidence-columns"><div><h4><Check size={14} /> Supporting observations</h4>{item.shared_attributes.length ? <p>Both reports name {item.shared_attributes.join(', ')} as the region.</p> : <p>Temporal and spatial similarity contribute to this candidate link.</p>}<p>Geographic separation: {item.distance_km} km.</p></div>
          <div><h4><CircleHelp size={14} /> Missing or limiting evidence</h4>{item.missing_evidence.length ? <p>{item.missing_evidence.join(', ')}</p> : <p>No missing fields are recorded for this pair.</p>}<p>Human review is required before administrative confirmation.</p></div></div>
        <div className="callout"><AlertTriangle size={15} /><span>Uncertainty rises when evidence is incomplete. Missing data never increases the estimated likelihood of an outbreak.</span></div>
      </section>
    </div>
    <section className="panel"><SectionTitle title="How to interpret this score" note="TRACE-ONE transparent evidence-aware rule set" />
      <div className="algorithm-cards">{[['Temporal', 'Closer observation times increase temporal similarity within a 7-day window.'], ['Geographic', 'Haversine distance contributes proximity, with a 120 km review radius.'], ['Reliability', 'Source reliability is an explicit, synthetic attribute in the score.'], ['Observability', 'Completeness contributes to the score; gaps are listed separately to support follow-up.']].map(([title, text]) => <div key={title}><span className="algorithm-icon"><Target size={16} /></span><h3>{title}</h3><p>{text}</p></div>)}</div>
    </section>
  </div>
}

function InvestigationsPage() {
  const { data, refresh } = useApp()
  const [filter, setFilter] = useState('All statuses')
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')
  const [historyItem, setHistoryItem] = useState<Investigation | null>(null)
  const [sla, setSla] = useState<Record<string, number | string | null> | null>(null)
  const [slaError, setSlaError] = useState('')
  const [slaLoading, setSlaLoading] = useState(true)
  const [slaRetry, setSlaRetry] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setSlaLoading(true)
    setSlaError('')
    void request<Record<string, number | string | null>>('/sla', { signal: controller.signal })
      .then(setSla)
      .catch(error => {
        if (controller.signal.aborted) return
        setSla(null)
        setSlaError(error instanceof Error ? error.message : 'SLA metrics are unavailable.')
      })
      .finally(() => { if (!controller.signal.aborted) setSlaLoading(false) })
    return () => controller.abort()
  }, [data?.investigations, slaRetry])
  if (!data) return null
  const items = data.investigations.filter(item => filter === 'All statuses' || item.status === filter)
  const update = async (item: Investigation, changes: { status?: string; priority?: string; sla_hours?: number; note?: string }) => {
    setBusy(item.id); setMessage('')
    try { await request(`/investigations/${item.id}`, { method: 'PATCH', body: JSON.stringify(changes) }); await refresh(); setMessage(`${item.id} updated and saved.`) }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Could not save investigation.') }
    finally { setBusy('') }
  }
  return <div className="page-stack investigation-page">
    <PageHeading eyebrow="HUMAN-IN-THE-LOOP WORKFLOW" title="Investigation command centre" description="Manage review status, transparent priorities, notes and prototype SLA aging." action={<a className="btn btn-ghost" href={`${API}/exports/investigations.csv`}><Download size={15} /> Export cases</a>} />
    {slaError && <div className="error-banner"><AlertTriangle size={15} />SLA summary unavailable: {slaError}<button className="table-action" onClick={() => setSlaRetry(value => value + 1)}>Retry</button></div>}
    <div className="investigation-summary">{['Open', 'Under Review', 'Escalated', 'Closed'].map((status, index) => <div className="summary-status" key={status}><span className={`summary-dot state-${index}`} /><span>{status}</span><b>{data.investigations.filter(item => item.status === status).length}</b></div>)}</div>
    <section className="panel"><SectionTitle title="Active investigation register" note="SLA hours are configurable prototype values, not official standards"
      action={<select className="compact-select" value={filter} onChange={event => setFilter(event.target.value)}><option>All statuses</option>{['Open', 'Under Review', 'Escalated', 'Closed'].map(status => <option key={status}>{status}</option>)}</select>} />
      {message && <div className="inline-message"><Check size={14} />{message}</div>}
      <div className="table-scroll"><table><thead><tr><th>Investigation</th><th>Event cluster / region</th><th>Age</th><th>SLA remaining</th><th>Priority</th><th>Status</th><th>SLA target</th><th>Update</th></tr></thead>
        <tbody>{items.map(item => <tr key={item.id}><td className="bold-cell">{item.id}<small className="cell-sub">{new Date(item.created_at).toLocaleDateString()}</small></td>
          <td>{item.event_id}<small className="cell-sub">{item.location}</small></td><td>{item.age_hours}h</td>
          <td>{item.status === 'Closed' ? 'Closed' : item.sla_breached ? <span className="text-critical">Overdue · {item.hours_overdue}h</span> : `${item.hours_remaining}h`}</td>
          <td><select className={`priority-select priority-${item.priority.toLowerCase()}`} disabled={busy === item.id} value={item.priority} onChange={event => void update(item, { priority: event.target.value })}>{['Routine', 'Elevated', 'High', 'Critical'].map(priority => <option key={priority}>{priority}</option>)}</select></td>
          <td><select className="status-select" disabled={busy === item.id} value={item.status} onChange={event => void update(item, { status: event.target.value })}>{['Open', 'Under Review', 'Escalated', 'Closed'].map(status => <option key={status}>{status}</option>)}</select></td>
          <td><select className="status-select" aria-label={`SLA target for ${item.id}`} disabled={busy === item.id} value={item.sla_hours} onChange={event => void update(item, { sla_hours: Number(event.target.value) })}>{[24, 48, 72, 96, 168].map(hours => <option key={hours} value={hours}>{hours}h</option>)}</select></td>
          <td><div className="table-actions"><button className="table-action" onClick={() => setHistoryItem(item)}>History</button>
            <button className="table-action" disabled={busy === item.id} onClick={() => { const note = window.prompt(`Add an investigation note for ${item.id}:`); if (note?.trim()) void update(item, { note: note.trim() }) }}>Add note</button></div></td></tr>)}
          {!items.length && <tr><td colSpan={8}><EmptyState text="No investigations in this status." /></td></tr>}</tbody></table></div>
    </section>
    <div className="lower-grid">
      <section className="panel"><SectionTitle title="SLA monitoring" note="Aging against configured prototype windows" />
        <div className="sla-summary"><GaugeRing value={data.metrics.sla_compliance} label="Within SLA" color="#65b981" /><div><h3>{sla?.overdue_investigations ?? data.metrics.overdue_investigations} overdue</h3>
          <p>Median time-to-closure: {sla?.median_time_to_closure_hours ?? (slaLoading ? 'Calculating' : 'Not available')} hours</p>
          <p>Overdue rate: {sla ? `${Math.round(Number(sla.overdue_rate) * 100)}%` : slaLoading ? 'Calculating' : 'Not available'}</p>
          <p>Closed within SLA: {sla?.closed_within_sla_percent ?? (slaLoading ? 'Calculating' : 'Not available')}%</p>
          <p>Median time-to-escalation: {sla?.median_time_to_escalation_hours ?? (slaLoading ? 'Calculating' : 'Not available')} hours</p>
        </div></div>
      </section>
      <section className="panel"><SectionTitle title="Investigation guidance" note="Decision support only" /><div className="callout tall-callout"><ShieldCheck size={17} /><span>Priority is a review queue aid. Investigators retain responsibility for decisions. Record history captures updates to status, priority, and notes.</span></div><Link to="/missing-evidence" className="btn btn-ghost"><CircleHelp size={15} /> Review missing evidence</Link></section>
    </div>
    {historyItem && <div className="modal-backdrop" onClick={() => setHistoryItem(null)}><section className="modal history-modal" onClick={event => event.stopPropagation()}>
      <div className="modal-head"><div><div className="eyebrow">INVESTIGATION AUDIT</div><h2>{historyItem.id} history</h2></div>
        <button className="icon-btn" onClick={() => setHistoryItem(null)} aria-label="Close history"><X size={17} /></button></div>
      <div className="history-current"><b>Current notes</b><p>{historyItem.notes || 'No notes recorded.'}</p></div>
      <div className="history-list">{historyItem.history.length ? [...historyItem.history].reverse().map((entry, index) =>
        <div className="history-entry" key={`${entry.at}-${index}`}><span className="history-dot" /><div><time>{new Date(entry.at).toLocaleString()}</time>{entry.changes.map(change => <p key={change}>{change}</p>)}</div></div>
      ) : <EmptyState text="No updates have been recorded yet." />}</div>
      <div className="modal-actions"><button className="btn btn-ghost" onClick={() => setHistoryItem(null)}>Close</button></div>
    </section></div>}
  </div>
}

function ResearchPage() {
  const [settings, setSettings] = useState({ ...DEFAULT_SIMULATION_SETTINGS })
  const [result, setResult] = useState<SimulationResult | null>(null)
  const [history, setHistory] = useState<SimulationResult[]>([])
  const [historyError, setHistoryError] = useState('')
  const [historyLoading, setHistoryLoading] = useState(true)
  const [evaluation, setEvaluation] = useState<Record<string, any> | null>(null)
  const [evaluationError, setEvaluationError] = useState('')
  const [evaluationLoading, setEvaluationLoading] = useState(true)
  const [evaluationRetry, setEvaluationRetry] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [historyRetry, setHistoryRetry] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setEvaluationLoading(true)
    setEvaluationError('')
    void request<Record<string, any>>('/evaluation', { signal: controller.signal })
      .then(setEvaluation)
      .catch(err => {
        if (controller.signal.aborted) return
        setEvaluation(null)
        setEvaluationError(err instanceof Error ? err.message : 'Evaluation metrics are unavailable.')
      })
      .finally(() => { if (!controller.signal.aborted) setEvaluationLoading(false) })
    return () => controller.abort()
  }, [evaluationRetry])
  useEffect(() => {
    const controller = new AbortController()
    setHistoryLoading(true)
    setHistoryError('')
    void request<SimulationResult[]>('/simulations', { signal: controller.signal })
      .then(setHistory)
      .catch(err => {
        if (controller.signal.aborted) return
        setHistory([])
        setHistoryError(err instanceof Error ? err.message : 'Simulation history is unavailable.')
      })
      .finally(() => { if (!controller.signal.aborted) setHistoryLoading(false) })
    return () => controller.abort()
  }, [historyRetry])
  const run = async () => {
    setBusy(true); setError(''); setResult(null)
    try {
      const completed = await request<SimulationResult>('/simulations', { method: 'POST', body: JSON.stringify(settings) })
      setResult(completed)
      setHistory(current => [completed, ...current.filter(run => run.run_id !== completed.run_id)])
    }
    catch (err) { setError(err instanceof Error ? err.message : 'Simulation failed.') }
    finally { setBusy(false) }
  }
  const reset = () => {
    setSettings({ ...DEFAULT_SIMULATION_SETTINGS })
    setResult(null)
    setError('')
  }
  const loadScenario = () => {
    setSettings({ ...DEFAULT_SIMULATION_SETTINGS })
    setResult(null)
    setError('')
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }
  const fields: { key: keyof typeof settings; label: string; min: number; max: number; unit: string }[] = [
    { key: 'missing_follow_up_percent', label: 'Missing follow-up records', min: 0, max: 80, unit: '%' },
    { key: 'reporting_delay_hours', label: 'Reporting delay', min: 0, max: 168, unit: 'hours' },
    { key: 'duplicate_frequency_percent', label: 'Duplicate report frequency', min: 0, max: 60, unit: '%' },
    { key: 'location_precision_km', label: 'Location uncertainty', min: 0, max: 100, unit: 'km' },
    { key: 'unrelated_nearby_events', label: 'Unrelated nearby events', min: 0, max: 30, unit: 'events' },
  ]
  return <div className="page-stack research-page">
    <PageHeading eyebrow="RESEARCH, EVALUATION & SCENARIOS" title="Research laboratory" description="Evaluate synthetic labelled pairs and test how missing evidence changes observability and follow-up priority." action={<span className="synthetic-tag"><span /> Reproducible synthetic data</span>} />
    {error && <div className="error-banner"><AlertTriangle size={15} />{error}</div>}
    <div className="research-layout">
      <section className="panel simulation-panel"><SectionTitle title="Simulation laboratory" note="Vary data conditions; original records remain unchanged" />
        <div className="scenario-chips"><span>Normal reporting</span><span>Missing follow-up</span><span>Delayed reports</span><span>Duplicate records</span><span>Low location precision</span></div>
        <div className="simulation-controls">{fields.map(field => <label key={field.key}><span>{field.label}<b>{settings[field.key]} {field.unit}</b></span>
          <input type="range" min={field.min} max={field.max} value={settings[field.key]} onChange={event => setSettings({ ...settings, [field.key]: Number(event.target.value) })} /></label>)}</div>
        <div className="simulation-actions">
          <button className="btn btn-primary" disabled={busy} onClick={() => void run()}>{busy ? <><span className="spinner small" /> Running simulation…</> : <><FlaskConical size={16} /> Run simulation</>}</button>
          <button className="btn btn-ghost" type="button" disabled={busy} onClick={reset}><RotateCcw size={14} /> Reset parameters</button>
        </div>
      </section>
      <section className="panel evaluation-panel"><SectionTitle title="Model evaluation" note={`Computed from ${evaluation?.sample_pairs ?? '—'} synthetic report pairs`} />
        <p className="muted-copy">{evaluation?.note ?? (evaluationError ? `Evaluation unavailable: ${evaluationError}` : evaluationLoading ? 'Calculating labelled-pair metrics…' : 'No evaluation metrics were returned.')}</p>
        {evaluationError && <button className="table-action" onClick={() => setEvaluationRetry(value => value + 1)}>Retry evaluation</button>}
        {!evaluationError && <div className="model-comparison"><ModelMetric title="Proximity baseline" result={evaluation?.baseline} /><ModelMetric title="TRACE-ONE evidence-aware" result={evaluation?.trace_one} highlight /></div>}
        {evaluation && <div className="confusion-matrices">{[['Baseline', evaluation.baseline.confusion_matrix], ['TRACE-ONE', evaluation.trace_one.confusion_matrix]].map(([label, matrix]) =>
          <div key={String(label)}><b>{String(label)} confusion matrix</b><span>TN {matrix[0][0]} · FP {matrix[0][1]} · FN {matrix[1][0]} · TP {matrix[1][1]}</span></div>)}</div>}
      </section>
    </div>
    {result && <section className="panel simulation-results"><SectionTitle title="Simulation results" note={`Run ${result.run_id} · synthetic scenario output · no disease risk inference`} action={<a className="btn btn-small btn-ghost" href={`${API}/exports/simulations.csv`}><Download size={14} /> Export results</a>} />
      <div className="result-metric-grid"><ResultMetric label="Follow-ups removed" value={result.follow_ups_removed} /><ResultMetric label="Completeness before" value={`${result.original_completeness}%`} />
        <ResultMetric label="Completeness after" value={`${result.simulated_completeness}%`} negative /><ResultMetric label="Uncertainty after" value={`${result.uncertainty_after}%`} negative />
        <ResultMetric label="Tasks created" value={result.follow_up_tasks_created} /><ResultMetric label="Existing tasks reused" value={result.follow_up_tasks_reused} />
        <ResultMetric label="Closed items not reopened" value={result.closed_follow_up_items_not_reopened} /></div>
      <div className="simulation-breakdown"><span>Original records: <b>{String(result.record_count)}</b></span><span>Scenario records: <b>{String(result.modified_record_count)}</b></span>
        <span>Reporting-delay items: <b>{String(result.delayed_reports)} total · {String(result.reporting_delay_items_added)} newly delayed</b></span><span>Duplicate records added: <b>{String(result.duplicate_records_added)} · {String(result.duplicate_review_tasks_created)} reviews</b></span>
        <span>Location precision impacts: <b>{String(result.location_precision_impacts)}</b></span><span>Unrelated nearby events: <b>{String(result.unrelated_nearby_events_added)}</b></span>
        <span>Evidence-gap items: <b>{String(result.evidence_gap_items_detected)} across {String(result.unique_records_with_evidence_gaps)} records</b></span>
        <span>Baseline links: <b>{String(result.baseline_links)}</b></span><span>Evidence-aware links: <b>{String(result.evidence_aware_links)}</b></span>
        <span>Unrelated-neighbor suggested links: <b>{String(result.unrelated_nearby_suggested_links)}</b></span></div>
      <div className="simulation-interpretation"><AlertTriangle size={16} /><span>Uncertainty components: {Object.entries(result.uncertainty_components).map(([name, value]) => `${name.replace(/_/g, ' ')} ${value}%`).join(' · ')}. These are synthetic review penalties, not disease-risk estimates.</span></div>
      <section className="priority-changes"><h3>New task priorities and rationale</h3>
        {result.priority_changes.length ? <div>{result.priority_changes.slice(0, 8).map((change, index) =>
          <p key={`${change.record_id}-${change.field}-${index}`}><b>{change.record_id} · {change.priority}</b> {change.priority_rationale}</p>)}
          {result.priority_changes.length > 8 && <small>{result.priority_changes.length - 8} further priority assignments are in the CSV export.</small>}</div>
          : <EmptyState text="No new task priorities were assigned in this scenario." />}</section>
      <div className="scenario-sample"><h3>Original vs. scenario sample</h3><div className="table-scroll"><table><thead><tr><th>Report / region</th><th>Coordinates before / after</th><th>Follow-up before / after</th><th>Missing fields before / after</th><th>Reported timestamp before / after</th></tr></thead>
        <tbody>{result.dataset_comparison.map(item => <tr key={item.record_id}><td className="bold-cell">{item.record_id}<small className="cell-sub">{item.region}</small></td>
          <td>{item.original_location} → {item.scenario_location}</td><td>{item.original_follow_up} → {item.scenario_follow_up}</td><td>{item.missing_fields_before} → {item.missing_fields_after}</td>
          <td>{new Date(item.original_reported_at).toLocaleString()} {new Date(item.original_reported_at).getTime() > Date.now() && <small className="future-timestamp">Future-dated synthetic</small>} → {new Date(item.scenario_reported_at).toLocaleString()} {new Date(item.scenario_reported_at).getTime() > Date.now() && <small className="future-timestamp">Future-dated synthetic</small>}</td></tr>)}</tbody></table></div></div>
      <div className="simulation-interpretation"><AlertTriangle size={16} /><span>{String(result.interpretation)}</span></div>
    </section>}
    <section className="panel judge-demo"><div className="demo-icon"><Sparkles size={20} /></div><div><h2>Judge demonstration · 40% missing follow-up</h2><p>Load the reproducible baseline scenario to see completeness fall, uncertainty rise, and follow-up work appear—without increasing relationship confidence from missingness alone.</p></div><button className="btn btn-ghost" onClick={loadScenario}>Load scenario</button></section>
    <section className="panel simulation-history"><SectionTitle title="Simulation history" note="Persisted scenarios; resetting controls does not delete run history"
      action={historyError ? <button className="table-action" onClick={() => setHistoryRetry(value => value + 1)}>Retry history</button> : undefined} />
      {historyError && <div className="error-banner">History unavailable: {historyError}</div>}
      {historyLoading ? <div className="loading-state"><span className="spinner small" />Loading simulation history…</div>
        : history.length ? <div className="table-scroll"><table><thead><tr><th>Run</th><th>Created</th><th>Missing follow-up</th><th>Delay</th><th>Duplicates</th><th>Location uncertainty</th><th>Unrelated neighbors</th></tr></thead>
          <tbody>{history.slice(0, 10).map(run => <tr key={run.run_id}><td className="bold-cell">{run.run_id}</td><td>{new Date(run.created_at).toLocaleString('en')}</td>
            <td>{run.parameters.missing_follow_up_percent}%</td><td>{run.parameters.reporting_delay_hours}h</td>
            <td>{run.parameters.duplicate_frequency_percent}%</td><td>{run.parameters.location_precision_km}km</td>
            <td>{run.parameters.unrelated_nearby_events}</td></tr>)}</tbody></table></div>
          : <EmptyState text="No saved simulations yet. Run a scenario to add it to history." />}</section>
    <div className="export-row"><h3>Research outputs</h3><a href={`${API}/exports/relationships.csv`}><Download size={14} /> Relationship CSV</a><a href={`${API}/exports/missing.csv`}><Download size={14} /> Evidence gaps CSV</a><a href={`${API}/exports/evaluation.csv`}><Download size={14} /> Evaluation CSV</a><button onClick={() => window.print()}><Printer size={14} /> Printable report</button></div>
  </div>
}

function ModelMetric({ title, result, highlight = false }: { title: string; result?: Record<string, any>; highlight?: boolean }) {
  return <div className={`model-box ${highlight ? 'model-highlight' : ''}`}><h3>{title}</h3>{result ? <div className="model-values">{[['Precision', result.precision], ['Recall', result.recall], ['F1 score', result.f1]].map(([label, value]) => <div key={String(label)}><span>{String(label)}</span><b>{Number(value).toFixed(3)}</b></div>)}</div> : <span className="muted-copy">Loading calculated metrics…</span>}</div>
}
function ResultMetric({ label, value, negative = false }: { label: string; value: unknown; negative?: boolean }) {
  return <div className="result-metric"><span>{label}</span><b className={negative ? 'text-amber' : ''}>{String(value)}</b></div>
}
function ScoreBar({ value }: { value: number }) {
  return <span className="scorebar"><i><em style={{ width: `${Math.round(value * 100)}%` }} /></i><b>{Math.round(value * 100)}</b></span>
}
function Detail({ label, value }: { label: string; value: string }) {
  return <div className="detail-row"><span>{label}</span><b>{value}</b></div>
}
function EmptyState({ text }: { text: string }) {
  return <div className="empty-state"><Layers3 size={20} /><span>{text}</span></div>
}

function AddReportDialog() {
  const { refresh } = useApp()
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const onOpen = () => setOpen(true)
    window.addEventListener('trace-one:add-report', onOpen)
    return () => window.removeEventListener('trace-one:add-report', onOpen)
  }, [])
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const payload = {
      category: String(form.get('category')), location: String(form.get('location')),
      latitude: Number(form.get('latitude')), longitude: Number(form.get('longitude')),
      observation_type: String(form.get('observation_type')), source_type: String(form.get('source_type')),
    }
    setBusy(true); setError('')
    try { await request('/reports', { method: 'POST', body: JSON.stringify(payload) }); await refresh(); setOpen(false) }
    catch (err) { setError(err instanceof Error ? err.message : 'Unable to create report.') }
    finally { setBusy(false) }
  }
  if (!open) return null
  return <div className="modal-backdrop" onClick={() => setOpen(false)}><div className="modal" onClick={event => event.stopPropagation()}>
    <div className="modal-head"><div><div className="eyebrow">SYNTHETIC REPORT</div><h2>Add health report</h2></div><button className="icon-btn" onClick={() => setOpen(false)} aria-label="Close"><X size={17} /></button></div>
    <form onSubmit={event => void submit(event)} className="report-form">
      <label>Health domain<select name="category" required><option>Animal Health</option><option>Human Health</option><option>Environmental Health</option></select></label>
      <label>Region<input name="location" required minLength={2} placeholder="e.g. Punjab" /></label>
      <div className="form-two"><label>Latitude<input name="latitude" type="number" step="any" min="-90" max="90" required defaultValue="30.9" /></label><label>Longitude<input name="longitude" type="number" step="any" min="-180" max="180" required defaultValue="75.85" /></label></div>
      <label>Observation type<input name="observation_type" required minLength={3} placeholder="e.g. Livestock observation" /></label>
      <label>Source type<input name="source_type" required placeholder="e.g. Veterinary network" /></label>
      {error && <div className="form-error">{error}</div>}
      <div className="modal-actions"><button type="button" className="btn btn-ghost" onClick={() => setOpen(false)}>Cancel</button><button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : <><FilePlus2 size={15} /> Save synthetic report</>}</button></div>
      <small>Saving creates a persisted report and an open investigation requiring follow-up.</small>
    </form>
  </div></div>
}

export default App
