import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Corrections } from './Corrections'
import {
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  Building2,
  CheckCheck,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  CircleX,
  Copy,
  Database,
  Download,
  FileSpreadsheet,
  History,
  Info,
  Layers,
  ListChecks,
  PencilLine,
  Radio,
  ShieldCheck,
  Upload,
  WandSparkles,
  type LucideIcon,
} from 'lucide-react'
import { Bar, BarChart, Cell, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { dateTime, type Metrics, type Source, pid, pretty, useWorkspace } from './ui'
import { ImportHistory } from './Imports'

function Empty() {
  const { openImport } = useWorkspace()
  return (
    <div className="empty-intro">
      <div className="panel launch">
        <div className="file-art">
          <span />
          <span />
          <div>
            <FileSpreadsheet size={46} />
          </div>
          <b>
            <ShieldCheck size={24} />
          </b>
        </div>
        <h1>Start with a property file</h1>
        <p>
          Import a CSV to check listing quality, find duplicate properties and see which records need a
          decision.
        </p>
        <button className="btn primary" onClick={openImport}>
          <Upload />
          Import CSV
        </button>
        <small>Preview your file and confirm mappings before processing.</small>
      </div>
      <div className="steps">
        <div>
          <WandSparkles />
          <h3>Standardize formats</h3>
          <p>Clean up addresses, dates and numbers while keeping every original row.</p>
        </div>
        <div>
          <ListChecks />
          <h3>Review exceptions</h3>
          <p>Compare conflicting sources and verify unusual values before accepting them.</p>
        </div>
        <div>
          <History />
          <h3>Trace every change</h3>
          <p>Inspect the evidence behind each correction and export clean records.</p>
        </div>
      </div>
    </div>
  )
}

function Heading({ title }: { title: string }) {
  const { data, openImport, openExport } = useWorkspace()
  const [open, setOpen] = useState(false)
  const current = data.latest!
  const imports = data.imports.filter((j) => j.status === 'completed')
  const latest = imports[0].id === current.id
  return (
    <div className="page-heading dash-heading">
      <div>
        <h1>{title}</h1>
        <div className="file-label">
          <span>{latest ? 'Latest import' : 'Selected import'}</span>
          <button onClick={() => setOpen(!open)} disabled={imports.length < 2} className="file-link">
            <FileSpreadsheet size={15} />
            {current.filename}
            {imports.length > 1 && <ChevronDown size={14} />}
          </button>
          <i />
          <span>{dateTime(current.created_at)}</span>
          {open && (
            <>
              <button
                className="menu-dismiss"
                onClick={() => setOpen(false)}
                aria-label="Close import list"
              />
              <div className="panel popover import-picker">
                {imports.map((j) => (
                  <Link key={j.id} to={'?import=' + j.id} onClick={() => setOpen(false)}>
                    {j.filename}
                    <small>{dateTime(j.created_at)}</small>
                  </Link>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
      <div className="heading-actions">
        <button className="btn" onClick={() => openExport()}>
          <Download />
          Export
        </button>
        <button className="btn primary" onClick={openImport}>
          <Upload />
          Import CSV
        </button>
      </div>
    </div>
  )
}

function MetricsRow() {
  const [params, setParams] = useSearchParams()
  const {
    data: { metrics: m, latest },
  } = useWorkspace()
  const filter = 'import=' + latest!.id
  const items: [string, number, LucideIcon, string, string][] = [
    ['Total records', m.total, Database, 'blue', '/properties?' + filter],
    ['Fully clean records', m.clean, CircleCheck, 'green', '/properties?status=clean&' + filter],
    ['Records standardized', m.corrected, Layers, 'violet', '?' + filter + '&changes=all'],
    ['Fields auto-corrected', m.fixes, WandSparkles, 'violet', '?' + filter + '&changes=all'],
    ['Needs human review', m.review, CircleAlert, 'amber', '/properties?status=review&' + filter],
    ['Rejected', m.rejected, CircleX, 'red', '/properties?status=rejected&' + filter],
    ['Duplicate groups', m.groups, Copy, 'sky', '/duplicates?' + filter],
  ]
  return (
    <section className="metric-grid" aria-label="Import totals">
      {items.map(([label, value, Icon, color, path]) => (
        <Link
          key={label}
          to={path}
          className={'panel stat' + (path.includes('changes=') ? ' change-stat' : '')}
        >
          <div className="stat-top">
            <span className={'tile ' + color}>
              <Icon size={18} />
            </span>
            <ArrowUpRight size={14} />
          </div>
          <b>{value.toLocaleString()}</b>
          <span>{label}</span>
        </Link>
      ))}
      {params.has('changes') && (
        <Corrections
          key={latest!.id}
          job={latest!}
          onClose={() => {
            const next = new URLSearchParams(params)
            next.delete('changes')
            setParams(next, { replace: true })
          }}
        />
      )}
    </section>
  )
}
export function Delta({ after, before }: { after: number; before: number }) {
  const change = +(after - before).toFixed(1)
  return (
    <span className={'delta' + (change < 0 ? ' down' : '')}>
      {change !== 0 && (change > 0 ? <ArrowUpRight size={13} /> : <ArrowDownRight size={13} />)}
      {change > 0 ? '+' : ''}
      {change} pts
    </span>
  )
}

function ScorePanel() {
  const {
    data: { latest, metrics: m },
  } = useWorkspace()
  const score = m.score
  return (
    <section className="panel score-panel">
      <div className="panel-head">
        <h2>
          Data quality score
          <Link
            to="/settings#formula"
            className="info"
            title="How scores are calculated"
            aria-label="How scores are calculated"
          >
            <Info size={15} />
          </Link>
        </h2>
        <Link to={'/quality?import=' + latest!.id} className="textlink">
          Details <ArrowRight size={14} />
        </Link>
      </div>
      {score != null ? (
        <>
          <div className="score-visual">
            <div className="gauge">
              <svg viewBox="0 0 160 160" aria-hidden="true">
                <circle cx="80" cy="80" r="66" stroke="#edf0fa" strokeWidth="13" fill="none" />
                <circle
                  cx="80"
                  cy="80"
                  r="66"
                  stroke="url(#arc)"
                  fill="none"
                  strokeLinecap="round"
                  strokeWidth="13"
                  pathLength="100"
                  strokeDasharray={score + ' 100'}
                  transform="rotate(-90 80 80)"
                />
                <defs>
                  <linearGradient id="arc" x1="0" y1="0" x2="1" y2="1">
                    <stop stopColor="#4546df" />
                    <stop offset="1" stopColor="#7975fa" />
                  </linearGradient>
                </defs>
              </svg>
              <div>
                <b>{score}</b>
                <span>out of 100</span>
              </div>
            </div>
            <div className="dimensions">
              {Object.entries(m.dimensions).map(([dim, value]) => (
                <div key={dim}>
                  <span>
                    {dim}
                    <b>{value}%</b>
                  </span>
                  <div>
                    <i style={{ width: value + '%' }} />
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="score-foot">
            <span>
              Before <b>{m.before}</b>
            </span>
            <ArrowRight size={15} />
            <span>
              Current <b>{score}</b>
            </span>
            <Delta after={score} before={m.before} />
          </div>
        </>
      ) : (
        <p className="empty">All records were consolidated into earlier properties.</p>
      )}
    </section>
  )
}

const issueNames: Record<string, string> = {
  'Suspicious square footage': 'Unusual floor area',
  'Missing beds or baths': 'Missing beds / baths',
}
export function issueRows(m: Pick<Metrics, 'found' | 'remaining'>) {
  return Object.keys({ ...m.found, ...m.remaining })
    .map((name) => ({
      name: issueNames[name] || name,
      detected: m.found[name] || 0,
      remaining: m.remaining[name] || 0,
    }))
    .sort((a, b) => b.detected - a.detected)
}
function IssuePanel() {
  const {
    data: { metrics: m, latest },
  } = useWorkspace()
  const [mode, setMode] = useState<'detected' | 'remaining'>('detected')
  const all = issueRows(m),
    rows = all.filter((i) => i[mode]).sort((a, b) => b[mode] - a[mode])
  return (
    <section className="panel issue-panel">
      <div className="panel-head">
        <h2>Issues by type</h2>
        <div className="switcher">
          {(['detected', 'remaining'] as const).map((k) => (
            <button
              key={k}
              className={mode === k ? 'selected' : ''}
              aria-pressed={mode === k}
              onClick={() => setMode(k)}
            >
              {pretty(k)}
            </button>
          ))}
        </div>
      </div>
      {rows.length ? (
        <div className="issue-chart" style={{ minHeight: Math.max(216, rows.length * 25) }}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              layout="vertical"
              data={rows}
              barCategoryGap="25%"
              margin={{ top: 0, right: 36, left: 0, bottom: 0 }}
            >
              <XAxis type="number" hide />
              <YAxis
                dataKey="name"
                type="category"
                axisLine={false}
                tickLine={false}
                interval={0}
                width={138}
                tickMargin={10}
                tick={{ fill: '#535e77', fontSize: 12, textAnchor: 'end' }}
              />
              <Tooltip
                cursor={{ fill: '#f6f7fd' }}
                content={({ payload }) => {
                  const point = payload?.[0]?.payload
                  return point ? (
                    <div className="panel chart-tip">
                      <b>{point.name}</b>
                      <p>Detected in {point.detected} records</p>
                      <p>Remaining in {point.remaining} records</p>
                    </div>
                  ) : null
                }}
              />
              <Bar
                dataKey={mode}
                radius={[0, 4, 4, 0]}
                barSize={11}
                isAnimationActive={false}
                minPointSize={2}
              >
                {rows.map((r, i) => (
                  <Cell key={r.name} fill={i === 0 ? '#5652e9' : i === 1 ? '#726ff1' : '#9897f7'} />
                ))}
                <LabelList
                  dataKey={mode}
                  position="right"
                  offset={8}
                  fontSize={12}
                  fontWeight={600}
                  fill="#3a435d"
                />
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <div className="empty">
          <CheckCheck />
          No issues {mode === 'detected' ? 'detected' : 'remaining'}.
        </div>
      )}
      <div className="issue-foot">
        <span>Records affected per issue</span>
        <Link className="textlink" to={'/quality?import=' + latest!.id}>
          Compare counts <ArrowRight size={14} />
        </Link>
      </div>
    </section>
  )
}

const sourceIcons: Record<string, [LucideIcon, string]> = {
  'County Records': [Building2, 'blue'],
  'Agent Spreadsheet': [FileSpreadsheet, 'green'],
  'Manual Entry': [PencilLine, 'amber'],
  'Partner Feed': [Radio, 'violet'],
  'Legacy System': [Database, 'sky'],
}
function previous(s: Source, imports: ReturnType<typeof useWorkspace>['data']['imports'], id: number) {
  return imports
    .slice(imports.findIndex((j) => j.id === id) + 1)
    .flatMap((j) => j.summary?.sources || [])
    .find((old) => old.name === s.name)
}
function Sources() {
  const {
    data: { latest, metrics: m, imports },
  } = useWorkspace()
  const hasHistory = m.sources.some((s) => previous(s, imports, latest!.id))
  return (
    <section className="panel source-panel">
      <div className="panel-head">
        <h2>Quality by source</h2>
        <span className="legend-note">{hasHistory ? 'vs. previous import' : 'Score / 100'}</span>
      </div>
      <div className="source-rows">
        {m.sources.map((s) => {
          const [Icon, color] = Object.hasOwn(sourceIcons, s.name)
              ? sourceIcons[s.name]
              : [Layers, 'blue'],
            prev = previous(s, imports, latest!.id)
          return (
            <Link
              key={s.name}
              to={'/properties?source=' + encodeURIComponent(s.name) + '&import=' + latest!.id}
              className="source-row"
            >
              <span className={'tile ' + color}>
                <Icon size={16} />
              </span>
              <span className="source-name">
                {s.name}
                <small>{s.count} records</small>
              </span>
              <div className="score-track">
                <i style={{ width: s.score + '%' }} />
              </div>
              <b>{s.score.toFixed(1)}</b>
              {hasHistory && (prev ? <Delta after={s.score} before={prev.score} /> : <small>New</small>)}
            </Link>
          )
        })}
        {!m.sources.length && <p className="empty">No active records in this import.</p>}
      </div>
    </section>
  )
}
function ActivityList() {
  const { data } = useWorkspace()
  return (
    <section className="panel activity-panel">
      <div className="panel-head">
        <h2>Recent activity</h2>
        <Link to="/audit" className="textlink">
          View audit history <ArrowRight size={14} />
        </Link>
      </div>
      <div className="activity-list">
        {data.activity.slice(0, 5).map((a) => (
          <Link key={a.id} to={a.property_id ? '/properties/' + a.property_id : '/imports'}>
            <span
              className={'tile ' + (a.actor !== 'Verity' ? 'violet' : a.property_id ? 'blue' : 'green')}
            >
              {a.actor !== 'Verity' ? (
                <PencilLine size={15} />
              ) : a.property_id ? (
                <History size={16} />
              ) : (
                <CheckCheck size={17} />
              )}
            </span>
            <div>
              <b>{a.action}</b>
              <small>
                {a.property_id
                  ? pid(a.property_id) + ' · ' + (a.address || pretty(a.field || ''))
                  : a.reason}
              </small>
            </div>
            <time title={dateTime(a.created_at)}>
              {new Date(a.created_at).toLocaleTimeString('en-US', {
                hour: 'numeric',
                minute: '2-digit',
              })}
            </time>
          </Link>
        ))}
      </div>
    </section>
  )
}
export function Overview() {
  const {
    data: { latest, metrics: m },
  } = useWorkspace()
  if (!latest) return <Empty />
  return (
    <>
      <Heading title="Import overview" />
      <MetricsRow />
      <div className="dashboard-grid">
        <ScorePanel />
        <IssuePanel />
      </div>
      {m.pending > 0 && (
        <div className="review-strip">
          <span>
            <ListChecks size={20} />
          </span>
          <div>
            <h3>{m.pending.toLocaleString()} decisions pending</h3>
            <p>
              {m.fixes} fields standardized · {m.pending - m.pairs} open field checks · {m.pairs}{' '}
              possible duplicate pairs
            </p>
          </div>
          <Link to={'/reviews?import=' + latest.id} className="btn">
            Open review queue <ArrowRight />
          </Link>
        </div>
      )}
      <div className="dashboard-grid secondary">
        <Sources />
        <ActivityList />
      </div>
      <ImportHistory compact />
    </>
  )
}
export function Quality() {
  const {
    data: { latest, metrics: m },
  } = useWorkspace()
  if (!latest) return <Empty />
  return (
    <>
      <Heading title="Data quality" />
      <div className="dashboard-grid">
        <ScorePanel />
        <Sources />
      </div>
      <section className="panel quality-counts">
        <div className="panel-head">
          <h2>Records affected by issue</h2>
          <Link className="textlink" to="/settings#formula">
            Scoring rules <ArrowRight size={14} />
          </Link>
        </div>
        <p className="muted">
          Each row counts a property once per problem type. A property can have several problems.
        </p>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Issue type</th>
                <th>Detected</th>
                <th>After processing</th>
                <th>Current</th>
              </tr>
            </thead>
            <tbody>
              {issueRows(m).map((row) => (
                <tr key={row.name}>
                  <td>{row.name}</td>
                  <td>{row.detected}</td>
                  <td>{issueRows(latest.summary).find((x) => x.name === row.name)?.remaining || 0}</td>
                  <td>{row.remaining}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted">
          {m.fixes} fields standardized · {m.valid} active records without invalid values ·{' '}
          {m.duplicates} possible duplicate records · {m.merged} merged
        </p>
      </section>
      <ImportHistory />
    </>
  )
}
