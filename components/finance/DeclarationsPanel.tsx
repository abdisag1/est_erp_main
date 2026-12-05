'use client'

import { useEffect, useState, useCallback } from 'react'
import { format } from 'date-fns'
import { toast } from 'sonner'
import { Plus, AlertTriangle, CheckCircle2, XCircle, ExternalLink } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DeclarationBadge, formatMoney } from '@/components/finance/shared'
import { DeclarationModal } from '@/components/finance/DeclarationModal'
import { DECLARATION_REASON_LABELS, type PaymentDeclaration } from '@/types/finance'

const FINANCE_ROLES = ['finance', 'finance_manager', 'admin']

type Row = PaymentDeclaration & { declarer?: { id: string; name: string; line_manager_id?: string | null } }

export function DeclarationsPanel({ currentUser, projects }: {
  currentUser: { id: string; role: string }
  projects: { id: string; name: string }[]
}) {
  const [rows, setRows] = useState<Row[] | null>(null)
  const [newOpen, setNewOpen] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)

  const load = useCallback(async () => {
    const res = await fetch('/api/finance/declarations')
    if (res.ok) setRows(await res.json())
    else toast.error('Failed to load declarations')
  }, [])

  useEffect(() => {
    let cancelled = false
    fetch('/api/finance/declarations')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('load'))))
      .then((d) => { if (!cancelled) setRows(d) })
      .catch(() => { if (!cancelled) toast.error('Failed to load declarations') })
    return () => { cancelled = true }
  }, [])

  const isFinance = FINANCE_ROLES.includes(currentUser.role)
  function canLeadApprove(d: Row) {
    return d.status === 'submitted' && d.declared_by !== currentUser.id && (
      d.project?.lead_id === currentUser.id || d.declarer?.line_manager_id === currentUser.id || currentUser.role === 'admin')
  }
  function canAccept(d: Row) {
    return d.status === 'lead_approved' && isFinance && d.declared_by !== currentUser.id && d.lead_approved_by !== currentUser.id
  }

  async function act(d: Row, action: 'lead_approve' | 'accept' | 'reject') {
    let reason: string | null = null
    if (action === 'reject') {
      reason = prompt('Reason for rejecting this declaration?')
      if (!reason?.trim()) return
    }
    setBusyId(d.id)
    try {
      const res = await fetch(`/api/finance/declarations/${d.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, reason }),
      })
      const b = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(b?.error ?? 'Action failed')
      await load()
      toast.success('Done')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Action failed')
    } finally {
      setBusyId(null)
    }
  }

  const waiting = (rows ?? []).filter((d) => canLeadApprove(d) || canAccept(d))
  const others = (rows ?? []).filter((d) => !waiting.includes(d))

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-slate-500">Payments made without a supplier receipt (limit 3,000 ETB each). Project lead approves, then finance accepts.</p>
        <button
          onClick={() => setNewOpen(true)}
          className="flex items-center gap-2 px-4 py-2 text-sm font-medium text-white rounded-lg shrink-0"
          style={{ background: 'var(--color-primary)' }}
        >
          <Plus className="w-4 h-4" /> Declare payment
        </button>
      </div>

      {rows === null ? (
        <p className="text-sm text-slate-400 text-center py-12">Loading…</p>
      ) : (
        <>
          {waiting.length > 0 && renderList('Waiting for you', waiting)}
          {renderList(waiting.length ? 'Other declarations' : undefined, others)}
        </>
      )}

      <DeclarationModal
        open={newOpen}
        onClose={() => setNewOpen(false)}
        onCreated={() => load()}
        projects={projects}
      />
    </div>
  )

  function renderList(title: string | undefined, rows: Row[]) {
    return (
      <div>
        {title && <h3 className="text-sm font-semibold text-slate-900 mb-2">{title}</h3>}
        <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-100">
          {rows.length === 0 && <p className="text-sm text-slate-400 text-center py-10">No declarations here.</p>}
          {rows.map((d) => (
            <div key={d.id} className="flex flex-col sm:flex-row sm:items-center gap-3 px-4 py-3">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-semibold text-slate-900">{formatMoney(Number(d.amount))}</span>
                  <DeclarationBadge status={d.status} />
                  {d.possible_split && (
                    <span className="inline-flex items-center gap-1 text-xs text-amber-700">
                      <AlertTriangle className="w-3 h-3" /> Same payee and day as another declaration
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-600 mt-0.5 truncate">
                  {DECLARATION_REASON_LABELS[d.reason_category]} · paid to {d.payee_name}{d.place ? ` at ${d.place}` : ''} — {d.reason}
                </p>
                <p className="text-xs text-slate-400 mt-0.5">
                  {d.reference} · {d.declarer?.name ?? '—'} · {format(new Date(d.payment_date), 'MMM d, yyyy')}
                  {d.project?.name ? ` · ${d.project.name}` : ''}
                  {d.status === 'rejected' && d.rejected_reason ? ` · Rejected: ${d.rejected_reason}` : ''}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {d.evidence_url && (
                  <a href={d.evidence_url} target="_blank" rel="noopener noreferrer" className="text-xs text-blue-600 inline-flex items-center gap-1">
                    Evidence <ExternalLink className="w-3 h-3" />
                  </a>
                )}
                {canLeadApprove(d) && (
                  <Button size="sm" onClick={() => act(d, 'lead_approve')} disabled={busyId === d.id}>
                    <CheckCircle2 className="w-4 h-4" /> Approve
                  </Button>
                )}
                {canAccept(d) && (
                  <Button size="sm" onClick={() => act(d, 'accept')} disabled={busyId === d.id}>
                    <CheckCircle2 className="w-4 h-4" /> Accept
                  </Button>
                )}
                {(canLeadApprove(d) || canAccept(d)) && (
                  <Button size="sm" variant="destructive" onClick={() => act(d, 'reject')} disabled={busyId === d.id}>
                    <XCircle className="w-4 h-4" /> Reject
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    )
  }
}
