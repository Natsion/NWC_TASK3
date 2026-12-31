import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock3,
  FileCheck2,
  GitMerge,
  Loader2,
  Search,
  Sparkles,
  X,
} from 'lucide-react'
import { api, Badge, dateTime, Modal, pid, post, pretty, show, useWorkspace } from './ui'
import './reviews.css'

type Value = string | number | null
type Property = { id: number; data: Record<string, Value>; version: number }
type Review = {
  id: number
  import_id: number
  property: Property
  related: Property | null
  field: string
  category: string
  review_type: string
  severity: string
  status: string
  created_at: string
  resolved_at: string | null
  resolution: string | null
  original_value: Value
  suggested_value: Value
  explanation: string
  penalty: number
  match: null | {
    level: string
    score: number
    evidence: { signal: string; weight: number; points: number; detail: string }[]
  }
}
type ReviewDetail = Review & {
  comparison?: Record<
    string,
    { value: Value; choice: 'a' | 'b' | null; conflict: boolean; reason: string }
  >
  originals?: { a: Record<string, Value>; b: Record<string, Value> }
  assistance?: { ai: boolean; text: string; message?: string }
}
type Decision = {
  action: 'approve' | 'edit' | 'reject' | 'false_positive' | 'defer' | 'merge' | 'separate'
  value?: string
  values?: Record<string, string | null>
  versions?: [number, number]
}
type Actions = { item: ReviewDetail; submit: (body: Decision) => void; busy: boolean }

const pageSize = 15
const statuses = ['open', 'pending', 'deferred', 'resolved', 'rejected', 'all']
const open = (r: Review) => r.status === 'pending' || r.status === 'deferred'
const source = (p: Property) => String(p.data.source || 'Unknown')
const address = (p: Property) => String(p.data.address || 'Address missing')
const text = (v: Value | undefined) => (v == null ? '' : String(v))
const options = (values: string[]) => [...new Set(values.filter(Boolean))].sort()
const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Unable to load reviews.')
const statusMatches = (r: Review, status: string) =>
  status === 'all' || (status === 'open' ? open(r) : r.status === status)
const pairFields = [
  'address',
  'city',
  'state',
  'zip_code',
  'price',
  'square_feet',
  'beds',
  'baths',
  'property_type',
  'estimated_value',
  'repair_estimate',
  'listing_date',
  'last_updated',
]

function differences(r: Review, requireBoth = false) {
  if (!r.related) return []
  const a = r.related.data,
    b = r.property.data
  return pairFields.filter(
    (f) => text(a[f]) !== text(b[f]) && (!requireBoth || (text(a[f]) && text(b[f]))),
  )
}

function sourceConflict(r: Review) {
  return r.related && source(r.related) !== source(r.property) && differences(r, true).length > 0
}

function PropertyLink({ property }: { property: Property }) {
  return (
    <Link className="vq-link" to={'/properties/' + property.id} onClick={(e) => e.stopPropagation()}>
      {pid(property.id)}
      <ArrowUpRight size={12} />
    </Link>
  )
}

function ReviewRow({
  item: r,
  duplicates,
  onOpen,
}: {
  item: Review
  duplicates: boolean
  onOpen: () => void
}) {
  const other = r.related
  const diffs = differences(r)
  return (
    <tr onClick={onOpen}>
      <td>
        <div className="vq-strong vq-line">{address(other || r.property)}</div>
        {other && address(other) !== address(r.property) && (
          <div className="vq-line">{address(r.property)}</div>
        )}
        <div className="vq-info">
          {other && <PropertyLink property={other} />}
          <PropertyLink property={r.property} />
        </div>
      </td>
      {duplicates && r.match ? (
        <>
          <td>
            <div className="vq-match">
              {r.match.score}
              <small>/100</small>
            </div>
            <div className="vq-note">{r.match.level} confidence</div>
          </td>
          <td>
            <span className="vq-line">
              {diffs.length
                ? diffs
                    .slice(0, 2)
                    .map((f) => pretty(f))
                    .join(', ')
                : 'Values agree'}
              {diffs.length > 2 && ' +' + (diffs.length - 2)}
            </span>
            {sourceConflict(r) && <div className="vq-note">Source conflict</div>}
          </td>
        </>
      ) : (
        <>
          <td>
            <div className="vq-strong">{r.review_type}</div>
            <div className="vq-note">{r.match ? r.match.score + '/100 match' : pretty(r.field)}</div>
          </td>
          <td>
            {r.match ? (
              <span className="vq-line">
                {sourceConflict(r) ? 'Sources disagree' : 'Check identity'}
              </span>
            ) : (
              <div className="vq-values">
                <span>
                  {text(r.original_value) ? show(r.original_value) : <i className="muted">Missing</i>}
                </span>
                {text(r.suggested_value) && (
                  <>
                    <ArrowRight size={14} />
                    <strong>{show(r.suggested_value)}</strong>
                  </>
                )}
              </div>
            )}
          </td>
          <td>
            <Badge value={r.severity} />
          </td>
        </>
      )}
      <td>
        {other && <div>{source(other)}</div>}
        {source(r.property)}
      </td>
      <td>
        <div className="vq-date">{dateTime(r.created_at)}</div>
        <Badge value={r.status} />
      </td>
      <td>
        <button className="btn small" type="button">
          {!open(r) ? 'View' : r.related ? 'Compare' : 'Review'} <ChevronRight size={14} />
        </button>
      </td>
    </tr>
  )
}

export function Reviews({ duplicates = false }: { duplicates?: boolean }) {
  const { revision, reload, notify } = useWorkspace()
  const [params, setParams] = useSearchParams()
  const [items, setItems] = useState<Review[]>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const get = (key: string) => params.get(key) || ''
  const status = get('status') || 'open'
  const term = get('q').trim().toLowerCase()
  const selected = get('item')
  const set = (key: string, value: string) => {
    const updated = new URLSearchParams(params)
    if (key !== 'page' && key !== 'item') updated.delete('page')
    if (value) updated.set(key, value)
    else updated.delete(key)
    setParams(updated, { replace: true })
  }

  useEffect(() => {
    let live = true
    setError('')
    api<Review[]>('/api/reviews')
      .then((data) => {
        if (live) setItems(data)
      })
      .catch((e) => {
        if (live) setError(errorText(e))
      })
    return () => {
      live = false
    }
  }, [revision, attempt])

  const rows = useMemo(() => (items || []).filter((r) => !duplicates || r.related), [items, duplicates])
  const typeOptions = options(rows.map((r) => r.review_type))
  if (rows.some(sourceConflict) && !typeOptions.includes('Source conflict'))
    typeOptions.push('Source conflict')
  const sources = options(
    rows.flatMap((r) => (r.related ? [source(r.related), source(r.property)] : [source(r.property)])),
  )
  const filtered = rows.filter((r) => {
    if (get('import') && String(r.import_id) !== get('import')) return false
    if (get('field') && get('field') !== r.field) return false
    if (
      get('type') &&
      get('type') !== r.review_type &&
      !(get('type') === 'Source conflict' && sourceConflict(r))
    )
      return false
    if (get('severity') && get('severity') !== r.severity) return false
    if (get('confidence') && get('confidence') !== r.match?.level) return false
    const properties = r.related ? [r.property, r.related] : [r.property]
    if (get('source') && !properties.some((p) => source(p) === get('source'))) return false
    return (
      !term ||
      properties.some((p) =>
        [
          pid(p.id),
          p.data.id,
          p.data.source_record_id,
          p.data.address,
          p.data.city,
          p.data.zip_code,
          source(p),
          r.review_type,
          pretty(r.field),
        ]
          .join(' ')
          .toLowerCase()
          .includes(term),
      )
    )
  })
  const results = filtered.filter((r) => statusMatches(r, status))
  const pageCount = Math.max(1, Math.ceil(results.length / pageSize))
  const page = Math.min(pageCount, Math.max(1, parseInt(get('page')) || 1))
  const offset = (page - 1) * pageSize
  const active = ['q', 'field', 'import', 'source', 'type', 'confidence', 'severity'].some((k) => get(k))
  const next = results.find((r) => r.status === 'pending') || results.find(open)
  const opened = rows.filter(open)
  const affected = new Set(
    opened.flatMap((r) => (r.related ? [r.property.id, r.related.id] : [r.property.id])),
  )
  const filter = (name: string, title: string, choices: string[]) => (
    <select aria-label={title} value={get(name)} onChange={(e) => set(name, e.target.value)}>
      <option value="">{title}</option>
      {[...new Set([...choices, get(name)])].filter(Boolean).map((option) => (
        <option key={option} value={option}>
          {name === 'severity' ? pretty(option) : option}
        </option>
      ))}
    </select>
  )

  return (
    <div className="vq-page">
      <div className="page-heading">
        <div>
          <h1>{duplicates ? 'Duplicate Detection' : 'Review Queue'}</h1>
          <p>
            {!items
              ? 'Checking property records…'
              : opened.length.toLocaleString() +
                (duplicates ? ' open pairs' : ' open decisions') +
                ' across ' +
                affected.size.toLocaleString() +
                (affected.size === 1 ? ' property record' : ' property records')}
          </p>
        </div>
        {next && (
          <button className="btn primary" onClick={() => set('item', String(next.id))}>
            {duplicates ? 'Compare next' : 'Review next'}
            <ArrowRight size={16} />
          </button>
        )}
      </div>
      <section className="panel vq-panel">
        <div className="vq-tabs" aria-label="Review status">
          {statuses
            .filter((s) => s !== 'rejected' || !duplicates)
            .map((s) => (
              <button key={s} aria-pressed={status === s} onClick={() => set('status', s)}>
                {pretty(s)}
                <span>{filtered.filter((r) => statusMatches(r, s)).length}</span>
              </button>
            ))}
        </div>
        <div className="filters vq-filters">
          <label className="vq-search">
            <Search size={16} />
            <input
              type="search"
              aria-label="Search reviews"
              placeholder="Search address or ID"
              value={get('q')}
              onChange={(e) => set('q', e.target.value)}
            />
          </label>
          {!duplicates && filter('type', 'All issue types', typeOptions)}
          {duplicates
            ? filter('confidence', 'All confidence levels', ['Very high', 'High', 'Possible'])
            : filter('severity', 'All severities', ['critical', 'warning', 'info'])}
          {filter('source', 'All sources', sources)}
          {get('import') && (
            <button className="btn small" onClick={() => set('import', '')}>
              Import #{get('import')}
              <X size={13} />
            </button>
          )}
          {get('field') && (
            <button className="btn small" onClick={() => set('field', '')}>
              {pretty(get('field'))}
              <X size={13} />
            </button>
          )}
          {active && (
            <button className="vq-reset" onClick={() => setParams({ status }, { replace: true })}>
              Clear filters
            </button>
          )}
        </div>
        {error ? (
          <div className="empty" role="alert">
            {error}
            <button className="btn" onClick={() => setAttempt((v) => v + 1)}>
              Try again
            </button>
          </div>
        ) : !items ? (
          <div className="empty" role="status">
            Loading reviews…
          </div>
        ) : !results.length ? (
          <div className="empty vq-empty">
            <CheckCircle2 size={28} />
            <strong>
              {active
                ? 'No records match these filters'
                : 'No ' + status.replace('all', '') + (duplicates ? ' pairs' : ' reviews')}
            </strong>
            {active || status !== 'open' ? (
              <button className="btn" onClick={() => setParams({})}>
                View open items
              </button>
            ) : (
              <Link to="/imports" className="btn">
                Go to imports
              </Link>
            )}
          </div>
        ) : (
          <>
            <div className="table-wrap">
              <table className="vq-list">
                <thead>
                  <tr>
                    <th>{duplicates ? 'Property pair' : 'Property'}</th>
                    {duplicates ? (
                      <>
                        <th>Match score</th>
                        <th>Differences</th>
                      </>
                    ) : (
                      <>
                        <th>Issue</th>
                        <th>Original → suggested</th>
                        <th>Severity</th>
                      </>
                    )}
                    <th>Source</th>
                    <th>Detected</th>
                    <th aria-label="Action" />
                  </tr>
                </thead>
                <tbody>
                  {results.slice(offset, offset + pageSize).map((item) => (
                    <ReviewRow
                      key={item.id}
                      item={item}
                      duplicates={duplicates}
                      onOpen={() => set('item', String(item.id))}
                    />
                  ))}
                </tbody>
              </table>
            </div>
            <div className="vq-pagination">
              <span>
                {offset + 1}–{Math.min(offset + pageSize, results.length)} of{' '}
                {results.length.toLocaleString()}
              </span>
              <div>
                <button
                  className="btn small"
                  aria-label="Previous page"
                  disabled={page <= 1}
                  onClick={() => set('page', String(page - 1))}
                >
                  <ChevronLeft size={15} />
                </button>
                <span>
                  {page} / {pageCount}
                </span>
                <button
                  className="btn small"
                  aria-label="Next page"
                  disabled={page >= pageCount}
                  onClick={() => set('page', String(page + 1))}
                >
                  <ChevronRight size={15} />
                </button>
              </div>
            </div>
          </>
        )}
      </section>
      {selected && (
        <ReviewDialog
          key={selected}
          id={selected}
          onClose={() => set('item', '')}
          onSaved={(message) => {
            set('item', '')
            notify(message)
            reload()
          }}
        />
      )}
    </div>
  )
}

const decisions = {
  approve: 'Suggestion approved',
  edit: 'Correction saved',
  reject: 'Record quarantined',
  false_positive: 'Value accepted as reported',
  defer: 'Review deferred',
  merge: 'Properties merged and both sources preserved',
  separate: 'Properties kept separate',
}

function ReviewDialog({
  id,
  onClose,
  onSaved,
}: {
  id: string
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const [item, setItem] = useState<ReviewDetail>()
  const { reviewer } = useWorkspace()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    let live = true
    setItem(undefined)
    setError('')
    if (!/^\d+$/.test(id)) {
      setError('Invalid review ID.')
      return
    }
    api<ReviewDetail>('/api/reviews/' + id)
      .then((data) => {
        if (live) setItem(data)
      })
      .catch((e) => {
        if (live) setError(errorText(e))
      })
    return () => {
      live = false
    }
  }, [id, retry])

  const submit = async (decision: Decision) => {
    if (busy || !item) return
    setBusy(true)
    setError('')
    try {
      await post('/api/reviews/' + id, { ...decision, reviewer, assisted: !!item.assistance?.ai })
      onSaved(decisions[decision.action])
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }
  return (
    <Modal
      title={item?.related ? 'Compare properties' : 'Review item'}
      wide={!!item?.related}
      onClose={() => {
        if (!busy) onClose()
      }}
    >
      {item ? (
        <div className="vq-dialog">
          {!open(item) && (
            <div className="vq-closed">
              <Badge value={item.status} />
              {pretty(item.resolution || item.status)}
              {item.resolved_at && ' · ' + dateTime(item.resolved_at)}
            </div>
          )}
          {item.related ? (
            <PairReview item={item} submit={submit} busy={busy} />
          ) : (
            <FieldReview item={item} submit={submit} busy={busy} />
          )}
        </div>
      ) : (
        !error && (
          <div className="empty" role="status">
            <Loader2 size={18} className="animate-spin" />
            Loading evidence…
          </div>
        )
      )}
      {error && (
        <div className="vq-error" role="alert">
          {error}
          <button className="btn small" onClick={() => setRetry((n) => n + 1)}>
            Reload review
          </button>
        </div>
      )}
    </Modal>
  )
}

function Guidance({ item }: { item: ReviewDetail }) {
  const help = item.assistance
  return (
    <div className="vq-guidance">
      <div>
        {help?.ai ? <Sparkles size={16} /> : <FileCheck2 size={16} />}
        {help?.ai ? 'AI recommendation' : 'Rule guidance'}
      </div>
      <p>{item.explanation}</p>
      {help?.text && help.text !== item.explanation && <p>{help.text}</p>}
      {help?.message && <p>{help.message}</p>}
    </div>
  )
}

function DeferButton({ item, submit, busy }: Actions) {
  if (item.status !== 'pending') return null
  return (
    <button className="btn" disabled={busy} onClick={() => submit({ action: 'defer' })}>
      <Clock3 size={15} />
      Defer
    </button>
  )
}

function FieldReview(props: Actions) {
  const { item, submit, busy } = props
  const [value, setValue] = useState('')
  const [rejecting, setRejecting] = useState(false)
  const canAccept =
    item.category !== 'invalid' && item.penalty < 15 && item.review_type !== 'Ambiguous date'
  const hasSuggestion = !!text(item.suggested_value)
  const current = item.property.data[item.field]
  return (
    <>
      <div>
        <div className="vq-inline">
          <h3>{item.review_type}</h3>
          <Badge value={item.severity} />
          {open(item) && <Badge value={item.status} />}
        </div>
        <div className="vq-inline vq-subtitle">
          {address(item.property)}
          <PropertyLink property={item.property} />
        </div>
        <div className="vq-subtitle">
          {source(item.property)} · {dateTime(item.created_at)}
        </div>
      </div>
      <div className="vq-compare-values">
        <div>
          <span>Original {pretty(item.field)}</span>
          <strong>{text(item.original_value) || 'Missing'}</strong>
        </div>
        <ArrowRight size={16} />
        {open(item) ? (
          <div>
            <span>Suggested value</span>
            <strong>{hasSuggestion ? text(item.suggested_value) : 'Verify with source'}</strong>
          </div>
        ) : (
          <div>
            <span>Current value</span>
            <strong>{text(current) || 'Missing'}</strong>
          </div>
        )}
      </div>
      <Guidance item={item} />
      {open(item) &&
        (rejecting ? (
          <div className="vq-confirm">
            <strong>Quarantine this record?</strong>
            <p>
              The current value stays unchanged. This record will be excluded from clean exports until
              corrected.
            </p>
            <div className="vq-actions">
              <button className="btn" onClick={() => setRejecting(false)} disabled={busy}>
                Cancel
              </button>
              <button
                className="btn danger"
                onClick={() => submit({ action: 'reject' })}
                disabled={busy}
              >
                Confirm rejection
              </button>
            </div>
          </div>
        ) : (
          <>
            <form
              className="vq-edit"
              onSubmit={(e) => {
                e.preventDefault()
                if (value.trim()) submit({ action: 'edit', value })
              }}
            >
              <label htmlFor="vq-value">Edit {pretty(item.field)}</label>
              <div>
                <input
                  id="vq-value"
                  value={value}
                  onChange={(event) => setValue(event.target.value)}
                  disabled={busy}
                  placeholder={item.field.includes('date') ? 'YYYY-MM-DD' : 'Enter a verified value'}
                  maxLength={1000}
                />
                <button
                  className={'btn' + (value.trim() ? ' primary' : '')}
                  disabled={!value.trim() || busy}
                >
                  Save edit
                </button>
              </div>
            </form>
            <div className="vq-actions">
              <DeferButton {...props} />
              <button className="btn danger" onClick={() => setRejecting(true)} disabled={busy}>
                {hasSuggestion ? 'Reject suggestion' : 'Reject record'}
              </button>
              {canAccept && (
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => submit({ action: 'false_positive' })}
                >
                  Mark as false positive
                </button>
              )}
              {hasSuggestion && (
                <button
                  className="btn primary"
                  disabled={busy || !!value.trim()}
                  onClick={() => submit({ action: 'approve' })}
                >
                  <Check size={16} />
                  Approve suggestion
                </button>
              )}
            </div>
          </>
        ))}
    </>
  )
}

function OriginalRecords({ a, b }: NonNullable<ReviewDetail['originals']>) {
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])]
  const original = (row: Record<string, Value>, field: string) => {
    if (!Object.hasOwn(row, field)) return <i className="muted">No column</i>
    return text(row[field]) || <i className="muted">Blank</i>
  }
  return (
    <details className="vq-details">
      <summary>Original CSV records</summary>
      <div className="table-wrap">
        <table className="vq-originals">
          <thead>
            <tr>
              <th>Input column</th>
              <th>Record A</th>
              <th>Record B</th>
            </tr>
          </thead>
          <tbody>
            {keys.map((field) => (
              <tr key={field}>
                <td>{field}</td>
                <td>{original(a, field)}</td>
                <td>{original(b, field)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}

type Pick = { mode: 'a' | 'b' | 'edit'; value: string | null }

function PairReview(props: Actions) {
  const { item, busy, submit } = props
  const [picks, setPicks] = useState<Record<string, Pick>>({})
  const [expand, setExpand] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const { related: a, property: b, match } = item
  if (!a || !match || !item.comparison)
    return <div role="alert">Comparison unavailable. Reload this review.</div>
  const fields = Object.entries(item.comparison).sort(
    (x, y) => Number(y[1].conflict) - Number(x[1].conflict),
  )
  const conflicts = fields.filter(([, info]) => info.conflict)
  const pending = fields.filter(
    ([field, info]) =>
      (info.conflict && !info.choice && !picks[field]) ||
      (picks[field]?.mode === 'edit' && !picks[field]?.value?.trim()),
  )
  const visible = expand || !conflicts.length ? fields : conflicts
  const editable = open(item)
  const pick = (field: string, mode: Pick['mode'], value: string | null) => {
    setConfirm(false)
    setPicks((current) => ({ ...current, [field]: { mode, value } }))
  }
  const merge = () =>
    submit({
      action: 'merge',
      versions: [a.version, b.version],
      values: Object.fromEntries(Object.entries(picks).map(([field, choice]) => [field, choice.value])),
    })
  const record = (p: Property, label: string) => (
    <div className="vq-record">
      <div className="vq-inline">
        <span>{label}</span>
        <PropertyLink property={p} />
      </div>
      <strong>{address(p)}</strong>
      <div>{[p.data.city, p.data.state, p.data.zip_code].filter(Boolean).join(' ')}</div>
      <div>
        {source(p)}
        {p.data.source_record_id && ' · ' + p.data.source_record_id}
      </div>
    </div>
  )
  return (
    <>
      <div className="vq-pair">
        {record(a, 'Record A')}
        <div className="vq-pair-score">
          <div>
            {match.score}
            <small>/100</small>
          </div>
          <span>{match.level} confidence</span>
        </div>
        {record(b, 'Record B')}
      </div>
      <div className="vq-signals">
        {match.evidence.map((signal) => (
          <div key={signal.signal} title={signal.detail}>
            <div>
              {signal.signal}
              <b>
                {signal.points}/{signal.weight}
              </b>
            </div>
            <div className="vq-meter">
              <span style={{ width: (signal.points / (signal.weight || 1)) * 100 + '%' }} />
            </div>
          </div>
        ))}
      </div>
      <details className="vq-details">
        <summary>How this score was calculated</summary>
        <dl>
          {match.evidence.map((signal) => (
            <div key={signal.signal}>
              <dt>{signal.signal}</dt>
              <dd>{signal.detail}</dd>
            </div>
          ))}
        </dl>
      </details>
      {item.originals && <OriginalRecords {...item.originals} />}
      <Guidance item={item} />
      <div className="vq-between">
        <h3>{editable ? 'Choose canonical values' : 'Current values'}</h3>
        {conflicts.length > 0 && conflicts.length < fields.length && (
          <button className="vq-reset" onClick={() => setExpand(!expand)}>
            {expand ? 'Show conflicts only' : 'Show all ' + fields.length + ' fields'}
          </button>
        )}
      </div>
      {editable && (
        <p className="vq-instructions">
          Select a value from either record or type a verified replacement. Blank selections will be
          checked again.
        </p>
      )}
      <div className="vq-grid" role="table" aria-label="Property comparison">
        <div className="vq-grid-head" role="row">
          <div role="columnheader">Field</div>
          <div role="columnheader">Record A</div>
          <div role="columnheader">Record B</div>
          {editable && <div role="columnheader">Merged value</div>}
        </div>
        {visible.map(([field, info]) => {
          const choice = picks[field] ? picks[field].mode : info.choice
          const value = picks[field] ? picks[field].value : info.value
          const required = info.conflict && !choice
          const option = (side: 'a' | 'b', data: Property) => {
            const display = text(data.data[field]) || 'Blank'
            return (
              <div role="cell">
                <span className="vq-mobile-label">Record {side.toUpperCase()}</span>
                {editable ? (
                  <button
                    className="vq-pick"
                    aria-pressed={choice === side}
                    disabled={busy}
                    aria-label={
                      'Use ' + pretty(field) + ' from record ' + side.toUpperCase() + ', ' + display
                    }
                    onClick={() => pick(field, side, text(data.data[field]) || null)}
                  >
                    {display}
                    {choice === side && <Check size={14} />}
                  </button>
                ) : (
                  display
                )}
              </div>
            )
          }
          return (
            <div className="vq-grid-row" key={field} role="row">
              <div role="rowheader">
                {pretty(field)}
                {required && <span className="vq-need">Choose a value</span>}
              </div>
              {option('a', a)}
              {option('b', b)}
              {editable && (
                <div role="cell">
                  <label className="vq-mobile-label" htmlFor={'vq-' + field}>
                    Merged value
                  </label>
                  <input
                    id={'vq-' + field}
                    value={text(value)}
                    aria-label={'Merged ' + pretty(field)}
                    maxLength={1000}
                    placeholder={required ? 'Select or edit' : 'Blank'}
                    disabled={busy}
                    onChange={(e) => pick(field, 'edit', e.target.value)}
                  />
                </div>
              )}
              {editable && info.conflict && (
                <p className="vq-rationale" role="cell">
                  {info.reason}
                </p>
              )}
            </div>
          )
        })}
      </div>
      {editable &&
        (confirm ? (
          <div className="vq-confirm">
            <strong>
              Merge {pid(b.id)} into {pid(a.id)}?
            </strong>
            <p>
              The selected values will be checked again. Both source records and their histories will
              remain available.
            </p>
            <div className="vq-actions">
              <button className="btn" disabled={busy} onClick={() => setConfirm(false)}>
                Go back
              </button>
              <button className="btn primary" onClick={merge} disabled={busy || !!pending.length}>
                <GitMerge size={16} />
                Confirm merge
              </button>
            </div>
          </div>
        ) : (
          <div className="vq-actions vq-pair-actions">
            <span aria-live="polite">
              {pending.length
                ? pending.length + (pending.length === 1 ? ' decision left' : ' decisions left')
                : 'Ready to confirm'}
            </span>
            <DeferButton {...props} />
            <button
              className="btn"
              disabled={busy}
              onClick={() => submit({ action: 'separate', versions: [a.version, b.version] })}
            >
              Keep separate
            </button>
            <button
              className="btn primary"
              disabled={busy || !!pending.length}
              onClick={() => setConfirm(true)}
            >
              <GitMerge size={16} />
              Merge records
            </button>
          </div>
        ))}
    </>
  )
}
