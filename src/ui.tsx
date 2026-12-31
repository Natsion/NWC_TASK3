import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'

export type Source = { name: string; count: number; score: number; before: number; clean: number }
export type Metrics = {
  total: number
  active: number
  clean: number
  review: number
  rejected: number
  merged: number
  corrected: number
  processed: number
  imported: number
  valid: number
  fixes: number
  pending: number
  pairs: number
  groups: number
  duplicates: number
  issues: number
  found: Record<string, number>
  remaining: Record<string, number>
  score: number | null
  before: number
  dimensions: Record<string, number | null>
  sources: Source[]
}
export type Job = {
  id: number
  filename: string
  created_at: string
  source: string
  status: string
  record_count: number
  summary: Metrics
  error?: string
  assistance?: { ai: boolean; text: string; message?: string }
}
export type Activity = {
  id: number
  property_id: number | null
  action: string
  actor: string
  field: string | null
  address: string
  created_at: string
  reason: string
}
export type Dashboard = {
  latest: Job | null
  imports: Job[]
  metrics: Metrics
  pending: number
  pairs: number
  activity: Activity[]
  exports: Record<string, number>
  ai: boolean
}
export const Workspace = createContext<{
  reviewer: string
  saveReviewer: (name: string) => void
  data: Dashboard
  revision: number
  reload: () => void
  notify: (message: string) => void
  openExport: (kind?: string) => void
  openImport: () => void
} | null>(null)
export function useWorkspace() {
  return useContext(Workspace)!
}

const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '')

export async function api<T = any>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(API_BASE + path, options)
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    const detail = Array.isArray(body.detail) ? body.detail[0]?.msg : body.detail
    throw new Error(detail || 'Verity could not complete this request. Check the server and try again.')
  }
  return response.json()
}
export function post<T = any>(path: string, body: unknown) {
  return api<T>(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}
export function pid(id: number) {
  return 'PROP-' + String(id).padStart(4, '0')
}
const names: Record<string, string> = {
  zip_code: 'ZIP code',
  id: 'Source property ID',
  source_record_id: 'Source record ID',
  estimated_value: 'Estimated value (ARV)',
  square_feet: 'Square feet',
  property_id: 'Property ID',
  price: 'Price',
}
export function pretty(field: string) {
  return Object.hasOwn(names, field)
    ? names[field]
    : (field || '').replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase())
}
export function show(value: any): string {
  if (value == null || value === '') return '—'
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}
export function dateTime(iso: string) {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}
export function Badge({ value }: { value: string }) {
  const token = value?.toLowerCase().replaceAll(' ', '-')
  return (
    <span className={'tag tag-' + token}>{token === 'review' ? 'Needs review' : pretty(value)}</span>
  )
}
export function Modal({
  title,
  onClose,
  children,
  wide = false,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  wide?: boolean
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      node.close()
      document.body.style.overflow = prev
    }
  }, [])
  return (
    <dialog
      className={'modal' + (wide ? ' modal-wide' : '')}
      aria-label={title}
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div>
        <div className="modal-heading">
          <h2>{title}</h2>
          <button type="button" className="iconbtn" aria-label="Close dialog" onClick={onClose}>
            <X size={19} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </dialog>
  )
}
