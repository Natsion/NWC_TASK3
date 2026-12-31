import { useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Download,
  FileSpreadsheet,
  History as HistoryIcon,
  Pencil,
  Search,
  SearchX,
  TriangleAlert,
  X,
} from 'lucide-react'
import { api, Badge, dateTime, Modal, pid, post, pretty, show, useWorkspace } from './ui'
import './records.css'

type Fields = Record<string, unknown>
type Property = {
  id: number
  import_id: number
  created_at: string
  status: string
  score: number
  before: number
  corrections: number
  merged_into: number | null
  data: Fields
  version: number
}
type Check = {
  id: number
  property_id: number
  related_id: number | null
  status: string
  review_type: string
  field: string
  severity: string
  original_value: unknown
  suggested_value: unknown
  explanation: string
  resolution: string | null
  rule_id: string
  match: { score: number } | null
}
type Source = {
  original_id: number
  source: string
  filename: string
  raw: Fields
  mapped: Fields
  import_id: number
  confidence: number | null
}
type Audit = {
  id: number
  created_at: string
  address?: string
  property_id: number | null
  import_id: number | null
  actor: string
  action: string
  field: string | null
  old_value: unknown
  new_value: unknown
  reason: string
  rule_id: string | null
  ai_assisted: boolean
  human_approved: boolean
}
type Details = Property & { reviews: Check[]; sources: Source[]; history: Audit[] }
type AuditPage = { items: Audit[]; actions: string[]; actors: string[]; total: number }

const pageSize = 25
const collator = new Intl.Collator('en-US', { numeric: true, sensitivity: 'base' })
const currency = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 0,
  maximumFractionDigits: 12,
})
const editable = [
  'address',
  'property_type',
  'city',
  'state',
  'zip_code',
  'price',
  'square_feet',
  'beds',
  'baths',
  'estimated_value',
  'repair_estimate',
  'listing_date',
  'last_updated',
]
const text = (v: unknown) => String(v ?? '')
const present = (v: unknown) => v != null && v !== ''
const format = (field: string, value: unknown) => {
  if (typeof value === 'number') {
    if (['price', 'estimated_value', 'repair_estimate'].includes(field)) return currency.format(value)
    if (field === 'square_feet') return value.toLocaleString('en-US', { maximumFractionDigits: 12 })
  }
  return show(value)
}

function useResource<T>(path: string, delay = 0) {
  const { revision } = useWorkspace()
  const [result, setResult] = useState<{ path: string; revision: number; data?: T; error?: string }>()
  useEffect(() => {
    let current = true
    const timer = setTimeout(() => {
      api<T>(path).then(
        (data) => current && setResult({ path, revision, data }),
        (err) => current && setResult({ path, revision, error: err.message }),
      )
    }, delay)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [path, revision, delay])
  const ready = result?.path === path && result.revision === revision
  return {
    data: ready ? result.data : undefined,
    error: ready ? result.error : undefined,
    last: result?.data,
  }
}

function Loading({ error }: { error?: string }) {
  const { reload } = useWorkspace()
  return (
    <div className="empty rv-message" role="status">
      {error ? (
        <>
          <TriangleAlert size={22} />
          {error}
          <button className="btn small" onClick={reload}>
            Try again
          </button>
        </>
      ) : (
        'Loading…'
      )}
    </div>
  )
}

function useFilters() {
  const [params, setParams] = useSearchParams()
  const { state } = useLocation()
  const get = (key: string) => params.get(key) || ''
  const patch = (changes: Record<string, string>) => {
    const next = new URLSearchParams(params)
    next.delete('page')
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value)
      else next.delete(key)
    }
    setParams(next, { replace: true, state })
  }
  const bind = (name: string) => ({
    value: get(name),
    onChange: (event: { target: { value: string } }) => patch({ [name]: event.target.value }),
  })
  const page = Math.max(1, Math.floor(Number(get('page')) || 1))
  const changePage = (next: number) => patch({ page: next > 1 ? String(next) : '' })
  return { get, patch, bind, page, changePage, clear: () => setParams({}, { replace: true }) }
}

function Pagination({
  total,
  page,
  changePage,
}: {
  total: number
  page: number
  changePage: (next: number) => void
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize))
  return (
    <nav className="rv-pagination" aria-label="Results pages">
      <span>
        {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} of {total.toLocaleString()}
      </span>
      <div>
        <button
          className="btn small"
          disabled={page <= 1}
          onClick={() => changePage(page - 1)}
          aria-label="Previous page"
        >
          <ChevronLeft size={15} />
        </button>
        <span>
          Page {page} of {pages}
        </span>
        <button
          className="btn small"
          disabled={page >= pages}
          onClick={() => changePage(page + 1)}
          aria-label="Next page"
        >
          <ChevronRight size={15} />
        </button>
      </div>
    </nav>
  )
}

function NoMatches({ clear }: { clear: () => void }) {
  return (
    <div className="empty rv-message">
      <SearchX size={25} />
      No results for these filters.
      <button className="btn small" onClick={clear}>
        Clear filters
      </button>
    </div>
  )
}

function Score({ value }: { value: number }) {
  return (
    <span className="rv-score" aria-label={value + ' out of 100'}>
      <span>
        <i
          style={{
            width: value + '%',
            background: value >= 90 ? '#15a47a' : value >= 70 ? '#e59c30' : '#e05761',
          }}
        />
      </span>
      {value}
    </span>
  )
}

const columns = [
  ['address', 'Address'],
  ['property_id', 'Property ID'],
  ['city', 'City'],
  ['state', 'State'],
  ['zip_code', 'ZIP'],
  ['price', 'Price'],
  ['beds', 'Beds'],
  ['baths', 'Baths'],
  ['square_feet', 'Sq ft'],
  ['source', 'Source'],
  ['score', 'Quality'],
  ['status', 'Status'],
]

function valueOf(row: Property, key: string) {
  if (key === 'property_id') return row.id
  if (key === 'score' || key === 'status') return row[key]
  return row.data[key]
}

function matchesQuality(score: number, quality: string) {
  if (quality === 'high') return score >= 90
  if (quality === 'medium') return score >= 70 && score < 90
  if (quality === 'low') return score < 70
  return true
}

export function Records() {
  const { openExport, openImport } = useWorkspace()
  const { data, error } = useResource<Property[]>('/api/properties')
  const { get, bind, patch, page, changePage, clear } = useFilters()
  const navigate = useNavigate()
  const location = useLocation()
  const state = { from: location.pathname + location.search }
  const [q, source, status, quality, batch, corrected] = [
    'q',
    'source',
    'status',
    'quality',
    'import',
    'corrected',
  ].map(get)
  const sort = get('sort') || 'property_id'
  const desc = get('dir') === 'desc'
  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase()
    return (data ?? [])
      .filter(
        (row) =>
          (!batch || String(row.import_id) === batch) &&
          (!source || source === row.data.source) &&
          (!status || row.status === status) &&
          (corrected !== 'true' || row.corrections > 0) &&
          matchesQuality(row.score, quality) &&
          (!term ||
            [pid(row.id), ...Object.values(row.data).map(show)].join(' ').toLowerCase().includes(term)),
      )
      .sort((a, b) => {
        const left = valueOf(a, sort),
          right = valueOf(b, sort)
        if (!present(left) || !present(right)) return +present(right) - +present(left)
        const order =
          typeof left === 'number' && typeof right === 'number'
            ? left - right
            : collator.compare(text(left), text(right))
        return desc ? -order : order
      })
  }, [data, q, source, status, quality, batch, corrected, sort, desc])
  const sources = [...new Set(data?.map((r) => text(r.data.source)))].sort()
  const batches = [...new Set(data?.map((r) => r.import_id))].sort((a, b) => b - a)
  const current = Math.min(page, Math.ceil(filtered.length / pageSize) || 1)
  const rows = filtered.slice((current - 1) * pageSize, current * pageSize)
  const active = !!(q || source || status || quality || batch || corrected)
  const headerSort = (key: string) => patch({ sort: key, dir: key === sort && !desc ? 'desc' : '' })
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Property records</h1>
          <p>
            {data
              ? (active ? filtered.length.toLocaleString() + ' of ' : '') +
                data.length.toLocaleString() +
                (data.length === 1 ? ' record' : ' records') +
                (batch ? ' · Import #' + batch : ' across all imports')
              : 'Loading records…'}
          </p>
        </div>
        <button className="btn" disabled={!data?.length} onClick={() => openExport('clean')}>
          <Download size={16} />
          Export
        </button>
      </div>
      <section className="panel rv-records">
        {!data ? (
          <Loading error={error} />
        ) : !data.length ? (
          <div className="empty rv-message">
            <Building2 size={28} />
            Import your first CSV to see property records.
            <button className="btn primary" onClick={openImport}>
              Import CSV
            </button>
          </div>
        ) : (
          <>
            <div className="filters rv-filters">
              <label className="rv-search">
                <Search size={16} />
                <input
                  {...bind('q')}
                  type="search"
                  aria-label="Search records"
                  placeholder="Search address, city or ID"
                />
              </label>
              <select aria-label="Source" {...bind('source')}>
                <option value="">All sources</option>
                {sources.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
              <select aria-label="Status" {...bind('status')}>
                <option value="">All statuses</option>
                <option value="clean">Clean</option>
                <option value="review">Needs review</option>
                <option value="rejected">Rejected</option>
                <option value="merged">Merged</option>
              </select>
              <select aria-label="Quality score" {...bind('quality')}>
                <option value="">All scores</option>
                <option value="high">90–100</option>
                <option value="medium">70–89</option>
                <option value="low">Below 70</option>
              </select>
              {(batches.length > 1 || batch) && (
                <select aria-label="Import" {...bind('import')}>
                  <option value="">All imports</option>
                  {batches.map((id) => (
                    <option key={id} value={id}>
                      Import #{id}
                    </option>
                  ))}
                </select>
              )}
              <label className="rv-flag">
                <input
                  type="checkbox"
                  checked={corrected === 'true'}
                  onChange={(e) => patch({ corrected: e.target.checked ? 'true' : '' })}
                />
                Auto-corrected
              </label>
              {active && (
                <button className="rv-link" onClick={clear}>
                  <X size={14} />
                  Clear
                </button>
              )}
            </div>
            {!rows.length ? (
              <NoMatches clear={clear} />
            ) : (
              <>
                <div className="table-wrap">
                  <table className="rv-grid">
                    <thead>
                      <tr>
                        {columns.map(([key, name]) => {
                          const activeSort = key === sort
                          const Icon = activeSort ? (desc ? ArrowDown : ArrowUp) : ArrowUpDown
                          return (
                            <th
                              key={key}
                              className={'rv-c-' + key}
                              aria-sort={activeSort ? (desc ? 'descending' : 'ascending') : 'none'}
                            >
                              <button onClick={() => headerSort(key)}>
                                {name}
                                <Icon size={12} />
                              </button>
                            </th>
                          )
                        })}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row) => {
                        const target = '/properties/' + row.id
                        return (
                          <tr
                            key={row.id}
                            onClick={(event) => {
                              if (
                                !(event.target as Element).closest('a') &&
                                !window.getSelection()?.toString()
                              )
                                navigate(target, { state })
                            }}
                          >
                            {columns.map(([key]) => (
                              <td key={key} className={'rv-c-' + key}>
                                {key === 'address' ? (
                                  <>
                                    <Link to={target} state={state} title={text(row.data.address)}>
                                      {text(row.data.address) || 'Missing address'}
                                    </Link>
                                    <small>
                                      {[row.data.city, row.data.state, row.data.zip_code]
                                        .filter(Boolean)
                                        .join(' ') || pid(row.id)}
                                    </small>
                                  </>
                                ) : key === 'property_id' ? (
                                  pid(row.id)
                                ) : key === 'score' ? (
                                  <Score value={row.score} />
                                ) : key === 'status' ? (
                                  <Badge value={row.status} />
                                ) : (
                                  format(key, row.data[key])
                                )}
                              </td>
                            ))}
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
                <Pagination total={filtered.length} page={current} changePage={changePage} />
              </>
            )}
          </>
        )}
      </section>
    </>
  )
}

function EditForm({ row, close }: { row: Details; close: () => void }) {
  const { reload, notify, reviewer } = useWorkspace()
  const [edits, setEdits] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const values = Object.fromEntries(Object.entries(edits).filter(([k, v]) => text(row.data[k]) !== v))
  async function save(event: FormEvent) {
    event.preventDefault()
    if (saving || !Object.keys(values).length) return
    setSaving(true)
    setError('')
    try {
      await post('/api/properties/' + row.id, { values, version: row.version, reviewer })
      close()
      notify('Property updated and rechecked.')
      reload()
    } catch (e) {
      setError((e as Error).message)
      setSaving(false)
    }
  }
  return (
    <Modal title={'Edit ' + pid(row.id)} onClose={() => !saving && close()} wide>
      <form onSubmit={save}>
        <p className="muted">
          Saving runs validation and duplicate checks again. The original source stays in the audit
          trail.
        </p>
        <div className="rv-edit-fields">
          {editable.map((field) => (
            <label key={field}>
              {pretty(field)}
              <input
                name={field}
                value={edits[field] ?? text(row.data[field])}
                placeholder={['listing_date', 'last_updated'].includes(field) ? 'YYYY-MM-DD' : 'Unknown'}
                disabled={saving}
                onChange={(event) => setEdits({ ...edits, [field]: event.target.value })}
              />
            </label>
          ))}
        </div>
        {error && (
          <p role="alert" className="rv-error">
            {error}
          </p>
        )}
        <div className="rv-actions">
          <button className="btn" type="button" disabled={saving} onClick={close}>
            Cancel
          </button>
          <button className="btn primary" type="submit" disabled={saving || !Object.keys(values).length}>
            {saving ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

const isOpen = (check: Check) => ['pending', 'deferred'].includes(check.status)
const reviewLink = (check: Check) =>
  (check.related_id ? '/duplicates' : '/reviews') + '?item=' + check.id

function Checks({ row }: { row: Details }) {
  return (
    <div className="rv-checks">
      {[false, true].map((pair) => {
        const checks = row.reviews
          .filter((r) => Boolean(r.related_id) === pair)
          .sort((a, b) => +isOpen(b) - +isOpen(a))
        return (
          <section key={String(pair)}>
            <h2>
              {pair ? 'Duplicate matches' : 'Field checks'}{' '}
              <span className="muted">({checks.length})</span>
            </h2>
            {!checks.length && (
              <p className="muted">{pair ? 'No candidate matches.' : 'All field checks passed.'}</p>
            )}
            {checks.map((r) => {
              const other = r.property_id === row.id ? r.related_id : r.property_id
              return (
                <article key={r.id}>
                  <div className="rv-interval">
                    <strong>{pair ? r.review_type : pretty(r.field) + ' · ' + r.review_type}</strong>
                    <Badge value={r.status} />
                  </div>
                  <p>{r.explanation}</p>
                  <div className="rv-interval">
                    {pair ? (
                      <span>
                        {r.match?.score}/100 match with{' '}
                        <Link className="rv-link" to={'/properties/' + other}>
                          {pid(other!)}
                        </Link>
                      </span>
                    ) : (
                      <span>
                        Reported {show(r.original_value)}
                        {present(r.suggested_value) && ' · Suggested ' + show(r.suggested_value)}
                      </span>
                    )}
                    {isOpen(r) ? (
                      <Link className="rv-link" to={reviewLink(r)}>
                        {pair ? 'Compare' : 'Review'}
                        <ArrowRight size={14} />
                      </Link>
                    ) : (
                      r.resolution && <span className="muted">{pretty(r.resolution)}</span>
                    )}
                  </div>
                </article>
              )
            })}
          </section>
        )
      })}
    </div>
  )
}

function SourceRecords({ row }: { row: Details }) {
  return (
    <div className="rv-sources">
      {row.sources.map((s, index) => (
        <details key={s.original_id} open={index === 0}>
          <summary>
            <FileSpreadsheet size={19} />
            <span>
              {s.source} · {pid(s.original_id)}
              <small>
                {s.filename} · Import #{s.import_id}
                {s.confidence != null && ' · Match score ' + s.confidence + '/100'}
              </small>
            </span>
            <ChevronDown size={16} />
          </summary>
          <table className="rv-values">
            <thead>
              <tr>
                <th>CSV header</th>
                <th>Original value</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(s.raw).map(([field, value]) => (
                <tr key={field}>
                  <th scope="row">{field}</th>
                  <td className="rv-raw">{show(value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {s.original_id !== row.id && (
            <Link className="rv-link" to={'/properties/' + s.original_id}>
              Open {pid(s.original_id)} <ArrowRight size={14} />
            </Link>
          )}
        </details>
      ))}
    </div>
  )
}

function Comparison({ row, viewChecks }: { row: Details; viewChecks: () => void }) {
  const [index, setIndex] = useState(0)
  const source = row.sources[index] ?? row.sources[0]
  const fields = [...editable, 'id', 'source_record_id', 'source'].filter(
    (key) => key in row.data || key in source.mapped,
  )
  const flagged = new Set(row.reviews.filter(isOpen).map((r) => r.field))
  return (
    <>
      <div className="rv-interval rv-compare-head">
        <h2>Property values</h2>
        {row.sources.length > 1 ? (
          <select
            value={index}
            onChange={(e) => setIndex(Number(e.target.value))}
            aria-label="Compare with source"
          >
            {row.sources.map((s, i) => (
              <option key={s.original_id} value={i}>
                {s.source} · {pid(s.original_id)}
              </option>
            ))}
          </select>
        ) : (
          <span className="muted">{source.source}</span>
        )}
      </div>
      <table className="rv-values">
        <thead>
          <tr>
            <th>Field</th>
            <th>{row.merged_into ? 'At merge' : 'Current'}</th>
            <th>Imported</th>
          </tr>
        </thead>
        <tbody>
          {fields.map((key) => {
            const changed = text(row.data[key]) !== text(source.mapped[key])
            return (
              <tr key={key}>
                <th scope="row">
                  {pretty(key)}
                  {flagged.has(key) && (
                    <button
                      className="rv-warning"
                      onClick={viewChecks}
                      aria-label={'View issues for ' + pretty(key)}
                      title="See open checks"
                    >
                      <CircleAlert size={14} />
                    </button>
                  )}
                </th>
                <td className={changed ? 'rv-changed' : ''}>{format(key, row.data[key])}</td>
                <td className="rv-raw">{show(source.mapped[key])}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <p className="rv-footnote">
        Highlighted values differ from the selected source. Source records include unmapped columns.
      </p>
    </>
  )
}

function PropertyView({ row }: { row: Details }) {
  const location = useLocation()
  const back = location.state?.from || '/properties'
  const [editing, setEditing] = useState(false)
  const { get, patch } = useFilters()
  const pending = row.reviews.filter(isOpen)
  const tabs = [
    ['values', 'Values'],
    ['checks', 'Checks & matches'],
    ['sources', 'Sources'],
    ['history', 'Audit history'],
  ]
  const tab = get('tab') || 'values'
  const selectTab = (key: string) => patch({ tab: key })
  return (
    <>
      <Link className="rv-link rv-back" to={back}>
        <ArrowLeft size={14} />
        {back.startsWith('/audit') ? 'Audit history' : 'Property records'}
      </Link>
      <div className="page-heading rv-heading">
        <div>
          <h1>{text(row.data.address) || 'Missing address'}</h1>
          <p>
            {[
              pid(row.id),
              [row.data.city, row.data.state, row.data.zip_code].filter(Boolean).join(' '),
              row.data.property_type,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        {row.merged_into ? (
          <Link className="btn" to={'/properties/' + row.merged_into}>
            View {pid(row.merged_into)} <ArrowRight size={15} />
          </Link>
        ) : (
          <button className="btn" onClick={() => setEditing(true)}>
            <Pencil size={15} />
            Edit record
          </button>
        )}
      </div>
      <div className="rv-detail">
        <aside>
          <section className="panel rv-profile">
            <div className="rv-interval">
              <h2>Data quality</h2>
              <Badge value={row.status} />
            </div>
            <div className="rv-points">
              <b>{row.score}</b>
              <span>/ 100</span>
            </div>
            <div className="rv-track">
              <span style={{ width: row.score + '%' }} />
            </div>
            <dl>
              <div>
                <dt>Before processing</dt>
                <dd>{row.before} / 100</dd>
              </div>
              <div>
                <dt>Automatic fixes</dt>
                <dd>{row.corrections}</dd>
              </div>
              <div>
                <dt>Source records</dt>
                <dd>{row.sources.length}</dd>
              </div>
              <div>
                <dt>Import</dt>
                <dd>
                  <Link to={'/properties?import=' + row.import_id} className="rv-link">
                    #{row.import_id}
                  </Link>
                </dd>
              </div>
            </dl>
          </section>
          <section className="panel rv-pending">
            <h2>
              Pending review <span className="muted">({pending.length})</span>
            </h2>
            {pending.length ? (
              pending.slice(0, 4).map((r) => (
                <Link key={r.id} to={reviewLink(r)}>
                  <CircleAlert size={16} />
                  <span>
                    {r.review_type}
                    <small>
                      {r.related_id
                        ? pid(r.property_id === row.id ? r.related_id : r.property_id) +
                          ' · ' +
                          r.match?.score +
                          '/100'
                        : pretty(r.field)}
                    </small>
                  </span>
                  <ChevronRight size={15} />
                </Link>
              ))
            ) : (
              <p>
                <CheckCircle2 size={16} />
                No pending decisions
              </p>
            )}
            {tab !== 'checks' && (
              <button className="rv-link" onClick={() => selectTab('checks')}>
                View all checks <ArrowRight size={14} />
              </button>
            )}
          </section>
        </aside>
        <section className="panel rv-inspect">
          <nav className="rv-tabs" aria-label="Property sections">
            {tabs.map(([key, name]) => (
              <button
                key={key}
                aria-current={tab === key ? 'page' : undefined}
                onClick={() => selectTab(key)}
              >
                {name}
              </button>
            ))}
          </nav>
          {tab === 'checks' ? (
            <Checks row={row} />
          ) : tab === 'sources' ? (
            <SourceRecords row={row} />
          ) : tab === 'history' ? (
            <AuditLog items={row.history} compact />
          ) : (
            <Comparison row={row} viewChecks={() => selectTab('checks')} />
          )}
        </section>
      </div>
      {editing && <EditForm row={row} close={() => setEditing(false)} />}
    </>
  )
}

export function PropertyDetail() {
  const { id } = useParams()
  const { data, error } = useResource<Details>('/api/properties/' + id)
  return data ? (
    <PropertyView row={data} key={id} />
  ) : (
    <section className="panel">
      <Loading error={error} />
    </section>
  )
}

function Change({ event }: { event: Audit }) {
  if (!present(event.old_value) && !present(event.new_value))
    return <span className="muted">No value change</span>
  return (
    <span className="rv-diff">
      <span title={show(event.old_value)}>{show(event.old_value)}</span>
      <ArrowRight size={13} />
      <span title={show(event.new_value)}>{show(event.new_value)}</span>
    </span>
  )
}

function AuditLog({ items, compact = false }: { items: Audit[]; compact?: boolean }) {
  const [selected, setSelected] = useState<Audit>()
  const location = useLocation()
  const state = { from: compact ? '/properties' : location.pathname + location.search }
  return (
    <>
      <div className="table-wrap rv-log">
        <table>
          <thead>
            <tr>
              <th>When</th>
              {!compact && <th>Property</th>}
              <th>Action</th>
              <th>Field</th>
              <th>Before &amp; after</th>
              <th>Actor</th>
              <th aria-label="Open event" />
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr
                key={item.id}
                onClick={(event) => {
                  if (!(event.target as Element).closest('a, button')) setSelected(item)
                }}
              >
                <td className="rv-when">
                  <time dateTime={item.created_at}>{dateTime(item.created_at)}</time>
                </td>
                {!compact && (
                  <td className="rv-log-property">
                    {item.property_id ? (
                      <Link to={'/properties/' + item.property_id} state={state}>
                        {item.address || pid(item.property_id)}
                        {item.address && <small>{pid(item.property_id)}</small>}
                      </Link>
                    ) : (
                      'Import #' + item.import_id
                    )}
                  </td>
                )}
                <td className="rv-log-action">
                  <button className="rv-open" onClick={() => setSelected(item)}>
                    <span>{item.action}</span>
                    <small>
                      {compact && item.property_id ? pid(item.property_id) : 'Event #' + item.id}
                    </small>
                  </button>
                </td>
                <td className="rv-log-field">{item.field ? pretty(item.field) : '—'}</td>
                <td className="rv-log-change">
                  <Change event={item} />
                </td>
                <td className="rv-log-actor">{item.actor}</td>
                <td className="rv-log-arrow">
                  <ChevronRight size={15} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {selected && (
        <Modal title={'Audit event #' + selected.id} onClose={() => setSelected(undefined)}>
          <div className="rv-event">
            <h2>
              {selected.action}
              {selected.field && ' · ' + pretty(selected.field)}
            </h2>
            <p>{selected.reason}</p>
            <div className="rv-change">
              <div>
                <small>Before</small>
                <span className="rv-raw">{show(selected.old_value)}</span>
              </div>
              <ArrowRight size={17} />
              <div>
                <small>After</small>
                <span className="rv-raw">{show(selected.new_value)}</span>
              </div>
            </div>
            <dl>
              {selected.property_id && (
                <div>
                  <dt>Property</dt>
                  <dd>
                    <Link
                      to={'/properties/' + selected.property_id}
                      className="rv-link"
                      state={state}
                      onClick={() => setSelected(undefined)}
                    >
                      {pid(selected.property_id)} <ArrowRight size={13} />
                    </Link>
                  </dd>
                </div>
              )}
              <div>
                <dt>Import</dt>
                <dd>#{selected.import_id}</dd>
              </div>
              <div>
                <dt>Time (UTC)</dt>
                <dd>{selected.created_at.replace('T', ' ').replace('+00:00', '')}</dd>
              </div>
              <div>
                <dt>Actor</dt>
                <dd>{selected.actor}</dd>
              </div>
              <div>
                <dt>Rule</dt>
                <dd>{selected.rule_id || '—'}</dd>
              </div>
              <div>
                <dt>AI assisted</dt>
                <dd>{selected.ai_assisted ? 'Yes' : 'No'}</dd>
              </div>
              <div>
                <dt>Human approved</dt>
                <dd>{selected.human_approved ? 'Yes' : 'No'}</dd>
              </div>
            </dl>
          </div>
        </Modal>
      )}
    </>
  )
}

export function History() {
  const { openExport } = useWorkspace()
  const { page, bind, get, clear, changePage } = useFilters()
  const params = new URLSearchParams({
    page: String(page),
    q: get('q'),
    actor: get('actor'),
    action: get('action'),
    date: get('date'),
  })
  const active = ['q', 'actor', 'action', 'date'].some((key) => get(key))
  const { data, last, error } = useResource<AuditPage>('/api/audit?' + params, get('q') ? 170 : 0)
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Audit history</h1>
          <p>Every import, automatic fix and reviewer decision is recorded here.</p>
        </div>
        <button className="btn" disabled={!last?.actors.length} onClick={() => openExport('audit')}>
          <Download size={16} />
          Export audit
        </button>
      </div>
      <section className="panel rv-records">
        <div className="filters rv-filters">
          <label className="rv-search">
            <Search size={16} />
            <input
              {...bind('q')}
              type="search"
              aria-label="Search by property"
              placeholder="Search address or property ID"
            />
          </label>
          <select aria-label="Action" {...bind('action')}>
            <option value="">All actions</option>
            {last?.actions.map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
          <select aria-label="Actor" {...bind('actor')}>
            <option value="">All actors</option>
            {last?.actors.map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
          <input type="date" aria-label="Date (UTC)" title="Filter by UTC date" {...bind('date')} />
          {active && (
            <button className="rv-link" onClick={clear}>
              <X size={14} />
              Clear
            </button>
          )}
        </div>
        {!data ? (
          <Loading error={error} />
        ) : !data.items.length ? (
          active || page > 1 ? (
            <NoMatches clear={clear} />
          ) : (
            <div className="empty rv-message">
              <HistoryIcon size={26} />
              Your first import will start the audit history.
            </div>
          )
        ) : (
          <>
            <AuditLog items={data.items} />
            <Pagination total={data.total} page={page} changePage={changePage} />
          </>
        )}
      </section>
    </>
  )
}
