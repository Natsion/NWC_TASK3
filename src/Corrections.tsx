import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, ChevronLeft, ChevronRight } from 'lucide-react'
import { api, type Job, Modal, pid, pretty, show } from './ui'
import './corrections.css'

type Change = {
  id: number
  property_id: number
  address: string | null
  source_record_id: string | null
  external_id: string | null
  field: string
  old_value: unknown
  new_value: unknown
  reason: string
}

function Value({ value }: { value: unknown }) {
  if (value == null || value === '') return <i className="muted">Blank</i>
  const text = show(value)
  return (
    <span className="change-value">
      {text.replace(/^ +| +$| {2,}/g, (spaces) => '·'.repeat(spaces.length)).replaceAll('\t', '⇥')}
    </span>
  )
}

export function Corrections({ job, onClose }: { job: Job; onClose: () => void }) {
  const [rows, setRows] = useState<Change[]>()
  const [error, setError] = useState('')
  const [field, setField] = useState('')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    api<Change[]>('/api/imports/' + job.id + '/corrections', { signal: controller.signal })
      .then(setRows)
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message)
      })
    return () => controller.abort()
  }, [job.id])
  const counts = useMemo(() => {
    const tally = new Map<string, number>()
    for (const row of rows || []) tally.set(row.field, (tally.get(row.field) || 0) + 1)
    return [...tally].sort((a, b) => b[1] - a[1])
  }, [rows])
  const term = query.trim().toLowerCase()
  const matches = (rows || []).filter(
    (r) =>
      (!field || field === r.field) &&
      (!term ||
        [
          r.address,
          r.source_record_id,
          r.external_id,
          pid(r.property_id),
          r.old_value,
          r.new_value,
          pretty(r.field),
        ]
          .join(' ')
          .toLowerCase()
          .includes(term)),
  )
  const size = 8,
    start = page * size
  return (
    <Modal title="Automatic corrections" wide onClose={onClose}>
      <div className="changes">
        <h3>
          {job.summary.fixes.toLocaleString()} fields corrected across{' '}
          {job.summary.corrected.toLocaleString()} records
        </h3>
        <p className="muted">
          {job.filename} · These changes happened during import. Standardized records can still need
          review.
        </p>
        {error ? (
          <div role="alert" className="error-box">
            {error}
          </div>
        ) : !rows ? (
          <p className="empty">Loading changes…</p>
        ) : (
          <>
            <div className="field-filters">
              {([['', rows.length], ...counts] as [string, number][]).map(([name, count]) => (
                <button
                  key={name}
                  aria-pressed={field === name}
                  onClick={() => {
                    setField(name)
                    setPage(0)
                  }}
                >
                  {name ? pretty(name) : 'All fields'} <b>{count}</b>
                </button>
              ))}
            </div>
            <div className="change-tools">
              <input
                type="search"
                aria-label="Search corrections"
                placeholder="Search address, ID or value…"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value)
                  setPage(0)
                }}
              />
              <Link className="textlink" to={'/properties?corrected=true&import=' + job.id}>
                View standardized records <ArrowRight size={14} />
              </Link>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Property</th>
                    <th>Field</th>
                    <th>Before</th>
                    <th>After</th>
                    <th>Why it changed</th>
                  </tr>
                </thead>
                <tbody>
                  {matches.slice(start, start + size).map((row) => (
                    <tr key={row.id}>
                      <td>
                        <Link to={'/properties/' + row.property_id}>
                          {row.address || pid(row.property_id)}
                        </Link>
                        <small>
                          {[pid(row.property_id), row.source_record_id, row.external_id]
                            .filter(Boolean)
                            .join(' · ')}
                        </small>
                      </td>
                      <td>{pretty(row.field)}</td>
                      <td>
                        <Value value={row.old_value} />
                      </td>
                      <td>
                        <Value value={row.new_value} />
                      </td>
                      <td>{row.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!matches.length && (
              <p className="empty">
                {rows.length
                  ? 'No changes match these filters.'
                  : 'No fields were automatically corrected.'}
              </p>
            )}
            <div className="change-tools muted">
              <span>· marks extra spaces in values. ⇥ marks tabs.</span>
              <div className="flex items-center gap-3">
                {matches.length ? start + 1 : 0}–{Math.min(start + size, matches.length)} of{' '}
                {matches.length}
                <button
                  className="btn small"
                  aria-label="Previous corrections"
                  disabled={!page}
                  onClick={() => setPage(page - 1)}
                >
                  <ChevronLeft />
                </button>
                <button
                  className="btn small"
                  aria-label="Next corrections"
                  disabled={start + size >= matches.length}
                  onClick={() => setPage(page + 1)}
                >
                  <ChevronRight />
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}
