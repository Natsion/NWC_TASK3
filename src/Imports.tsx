import { useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import {
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronRight,
  CloudUpload,
  Download,
  FileCheck2,
  FileSpreadsheet,
  Info,
  LoaderCircle,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Upload,
} from 'lucide-react'
import { api, Badge, dateTime, type Job, Modal, post, pretty, useWorkspace } from './ui'

type Preview = {
  id: number
  filename: string
  headers: string[]
  preview: Record<string, string>[]
  count: number
  mapping: Record<string, string>
  fields: string[]
}

const types: Record<string, [string, string]> = {
  clean: ['Clean records', 'Current canonical values that cleared all checks.'],
  original: ['Original records', 'Source rows exactly as uploaded, including extra columns.'],
  review: ['Needs review', 'Records with unresolved checks or possible matches.'],
  rejected: ['Rejected records', 'Quarantined rows and rejected corrections.'],
  audit: ['Audit history', 'All recorded changes, decisions and rule evidence.'],
}
export function ExportDialog({ initial, onClose }: { initial: string; onClose: () => void }) {
  const { data, notify } = useWorkspace()
  const [kind, setKind] = useState(initial)
  return (
    <Modal title="Export data" onClose={onClose}>
      <p className="muted mb-4">Choose a CSV from all imports in this workspace.</p>
      <div className="export-options">
        {Object.entries(types).map(([key, [title, description]]) => (
          <label key={key} className={key === kind ? 'chosen' : ''}>
            <input
              type="radio"
              name="export"
              value={key}
              checked={key === kind}
              onChange={() => setKind(key)}
            />
            <span>
              <b>{title}</b>
              <small>{description}</small>
            </span>
            <strong>{data.exports[key].toLocaleString()}</strong>
          </label>
        ))}
      </div>
      <div className="dialog-footer">
        <span className="muted text-xs">{data.exports[kind].toLocaleString()} rows · UTF-8 CSV</span>
        <a
          className="btn primary"
          href={'/api/export/' + kind}
          download
          onClick={() => {
            notify('Download requested for verity-' + kind + '.csv')
            setTimeout(onClose, 200)
          }}
        >
          <Download />
          Download CSV
        </a>
      </div>
    </Modal>
  )
}

export function Dropzone({
  onPick,
  disabled = false,
}: {
  onPick: (f: File) => void
  disabled?: boolean
}) {
  const [drag, setDrag] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  return (
    <div
      className={'dropzone' + (drag ? ' dragging' : '')}
      onDragOver={(e) => {
        e.preventDefault()
        setDrag(true)
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDrag(false)
        if (!disabled && e.dataTransfer.files.length) onPick(e.dataTransfer.files[0])
      }}
    >
      <span className="drop-icon">
        <CloudUpload size={28} />
      </span>
      <h2>Drop a CSV file here</h2>
      <p>UTF-8 CSV · Up to 10 MB or 20,000 records</p>
      <button className="btn primary" disabled={disabled} onClick={() => input.current?.click()}>
        Choose file
      </button>
      <input
        aria-label="CSV file"
        type="file"
        accept=".csv,text/csv"
        ref={input}
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0]
          if (file) onPick(file)
          e.target.value = ''
        }}
      />
    </div>
  )
}

export function ImportDialog({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate(),
    { data, reload, reviewer } = useWorkspace()
  const [preview, setPreview] = useState<Preview>(),
    [job, setJob] = useState<Job>()
  const [mapping, setMapping] = useState<Record<string, string>>({}),
    [source, setSource] = useState('')
  const [busy, setBusy] = useState(''),
    [error, setError] = useState('')
  const [mapOpen, toggleMap] = useState(false)
  const mapped = Object.values(mapping).filter(Boolean)
  const duplicate = new Set(mapped).size !== mapped.length
  async function pick(file: File) {
    setError('')
    if (!/\.csv$/i.test(file.name) || file.size > 10 * 1024 * 1024 || !file.size) {
      setError('Select a non-empty CSV file up to 10 MB.')
      return
    }
    setBusy('Inspecting columns and checking row lengths…')
    try {
      const form = new FormData()
      form.append('file', file)
      const res = await api<Preview>('/api/imports/preview', { method: 'POST', body: form })
      setPreview(res)
      setMapping(res.mapping)
      toggleMap(!res.mapping.address)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy('')
    }
  }
  async function confirm() {
    if (!preview) return
    setBusy('Normalizing values, checking rules and comparing addresses…')
    setError('')
    try {
      const result = await post<Job>('/api/imports/' + preview.id + '/confirm', {
        mapping,
        source,
        reviewer,
      })
      setJob(result)
    } catch (e) {
      setError((e as Error).message + ' Choose the file again to retry.')
    } finally {
      setPreview(undefined)
      setBusy('')
      reload()
    }
  }
  function dismiss() {
    if (busy) return
    if (preview) api('/api/imports/' + preview.id, { method: 'DELETE' }).catch(() => {})
    onClose()
  }
  return (
    <Modal
      title={job ? 'Import complete' : preview ? 'Preview import' : 'Import CSV'}
      onClose={dismiss}
      wide={!!preview && !busy}
    >
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      {busy ? (
        <div role="status" className="processing">
          <LoaderCircle size={32} className="animate-spin text-primary" />
          <h3>{busy}</h3>
          <progress />
        </div>
      ) : job ? (
        <>
          <div className="success-note">
            <CheckCircle2 size={21} />
            <span>
              Processed {job.record_count} records from <b>{job.filename}</b>
            </span>
          </div>
          <div className="summary-grid">
            {[
              ['Clean records', job.summary.clean],
              ['Needs review', job.summary.review],
              ['Rejected', job.summary.rejected],
              ['Fields corrected', job.summary.fixes],
              ['Duplicate groups', job.summary.groups],
              ['Quality score', job.summary.score],
            ].map(([label, value]) => (
              <div key={label}>
                <b>{value}</b>
                <p>{label}</p>
              </div>
            ))}
          </div>
          <div className="explanation">
            <h3>
              {job.assistance?.ai ? (
                <>
                  <Sparkles size={15} /> AI summary
                </>
              ) : (
                <>
                  <FileCheck2 size={15} /> Import summary
                </>
              )}
            </h3>
            <p>{job.assistance?.text}</p>
          </div>
          <div className="dialog-footer">
            <button
              className="btn"
              onClick={() => {
                onClose()
                navigate('/reviews?import=' + job.id)
              }}
            >
              Review queue
            </button>
            <button
              className="btn primary"
              onClick={() => {
                onClose()
                navigate('/')
              }}
            >
              View overview <ArrowRight />
            </button>
          </div>
        </>
      ) : preview ? (
        <>
          <div className="file-note">
            <FileSpreadsheet size={21} />
            <b>{preview.filename}</b>
            <span className="muted">
              {preview.count.toLocaleString()} records · {preview.headers.length} columns
            </span>
          </div>
          {data.imports.some((i) => i.filename === preview.filename && i.status === 'completed') && (
            <p className="warn-note">
              <Info size={16} />
              This filename has been imported before. A new import will check for matches with existing
              records.
            </p>
          )}
          <div className="mapping">
            <button
              className="mapping-header"
              onClick={() => toggleMap(!mapOpen)}
              aria-expanded={mapOpen}
            >
              <SlidersHorizontal size={16} />
              <b>Column mapping</b>
              <span>
                {mapped.length} mapped · {preview.headers.length - new Set(mapped).size} kept as extra
                fields
              </span>
              <ChevronRight size={16} className={mapOpen ? 'rotate-90' : ''} />
            </button>
            {mapOpen && (
              <div className="mapping-grid">
                {preview.fields.map((field) => (
                  <label key={field}>
                    {pretty(field)}
                    {field === 'address' ? ' *' : ''}
                    <select
                      value={mapping[field] || ''}
                      onChange={(e) => setMapping({ ...mapping, [field]: e.target.value })}
                    >
                      <option value="">Unmapped</option>
                      {preview.headers.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
            )}
          </div>
          {(!mapping.address || duplicate) && (
            <p className="error-box">
              {duplicate
                ? 'A CSV column can only be mapped once.'
                : 'Choose the column containing the street address.'}
            </p>
          )}
          <label className="source-fallback">
            Source for rows without a label
            <select value={source} onChange={(e) => setSource(e.target.value)}>
              {[
                'Unknown',
                'County Records',
                'Partner Feed',
                'Agent Spreadsheet',
                'Legacy System',
                'Manual Entry',
              ].map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
          <h3 className="mb-2">First {preview.preview.length} records</h3>
          <div className="table-wrap preview-table">
            <table>
              <thead>
                <tr>
                  {preview.headers.map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {preview.preview.map((row, i) => (
                  <tr key={i}>
                    {preview.headers.map((h) => (
                      <td key={h}>{row[h] || '—'}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="dialog-footer">
            <button className="btn" onClick={dismiss}>
              Cancel
            </button>
            <button className="btn primary" onClick={confirm} disabled={!mapping.address || duplicate}>
              <Check />
              Confirm import
            </button>
          </div>
        </>
      ) : (
        <>
          <Dropzone onPick={pick} />
          <p className="privacy">
            <ShieldCheck size={16} />
            Preview the first 10 rows and check column mappings before importing. Existing records stay
            intact.
          </p>
        </>
      )}
    </Modal>
  )
}

export function ImportHistory({ compact = false }: { compact?: boolean }) {
  const { data } = useWorkspace()
  return (
    <section className="panel import-history">
      <div className="panel-head">
        <h2>Import history</h2>
        {compact ? (
          <Link className="textlink" to="/imports">
            View all <ArrowRight size={14} />
          </Link>
        ) : (
          <span className="muted text-xs">At time of import</span>
        )}
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>File name</th>
              <th>Imported</th>
              <th>Records</th>
              <th>Clean</th>
              <th>Review</th>
              {!compact && <th>Rejected</th>}
              <th>Score</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {(compact ? data.imports.slice(0, 4) : data.imports).map((j) => (
              <tr key={j.id}>
                <td>
                  <div className="flex items-center gap-2">
                    <FileSpreadsheet size={17} className="text-emerald-600" />
                    <b>{j.filename}</b>
                  </div>
                  {j.error && <small className="text-red-600">{j.error}</small>}
                </td>
                <td className="muted">{dateTime(j.created_at)}</td>
                <td>{j.record_count}</td>
                <td>{j.summary?.clean ?? '—'}</td>
                <td>{j.summary?.review ?? '—'}</td>
                {!compact && <td>{j.summary?.rejected ?? '—'}</td>}
                <td>{j.summary?.score ?? '—'}</td>
                <td>
                  <Badge value={j.status} />
                </td>
                <td>
                  {j.summary && (
                    <Link to={'/?import=' + j.id} className="textlink" aria-label={'View ' + j.filename}>
                      View <ChevronRight size={14} />
                    </Link>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!data.imports.length && <p className="empty">No imports yet.</p>}
    </section>
  )
}

export function Imports() {
  const { openImport, openExport, data } = useWorkspace()
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Imports</h1>
          <p>Bring new source data into the workspace and track each batch.</p>
        </div>
        <div className="flex gap-2">
          {!!data.latest && (
            <button className="btn" onClick={() => openExport('original')}>
              <Download />
              Export
            </button>
          )}
          <button className="btn primary" onClick={openImport}>
            <Upload />
            Import CSV
          </button>
        </div>
      </div>
      <ImportHistory />
    </>
  )
}
