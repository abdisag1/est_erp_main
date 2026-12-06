'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { formatMoney } from '@/components/finance/shared'
import { ExpenseRegisterBar } from '@/components/finance/ExpenseRegisterBar'

interface CostRow {
  project_id: string
  project_name: string
  project_status: string
  budget: number | null
  committed: number
  paid: number
  paid_receipted: number
  paid_declared: number
  paid_missing_receipt: number
  vat_paid: number
  wht_withheld: number
  declared_direct?: number
  declared_direct_pending?: number
}

export function ProjectCostsPanel({ currentUser, people, projectLeads }: {
  currentUser: { id: string; role: string }
  people: { id: string; name: string }[]
  projectLeads: Record<string, string | null>
}) {
  const [rows, setRows] = useState<CostRow[] | null>(null)
  const [leads, setLeads] = useState(projectLeads)
  const [editingBudget, setEditingBudget] = useState<string | null>(null)
  const [budgetInput, setBudgetInput] = useState('')
  const canEdit = ['admin', 'finance_manager'].includes(currentUser.role)

  useEffect(() => {
    let cancelled = false
    fetch('/api/finance/project-costs')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('load'))))
      .then((d) => { if (!cancelled) setRows(d) })
      .catch(() => { if (!cancelled) toast.error('Failed to load project costs') })
    return () => { cancelled = true }
  }, [])

  async function setLead(projectId: string, leadId: string) {
    const prev = leads[projectId] ?? null
    setLeads((l) => ({ ...l, [projectId]: leadId || null }))
    const res = await fetch(`/api/finance/projects/${projectId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lead_id: leadId || null }),
    })
    if (!res.ok) {
      setLeads((l) => ({ ...l, [projectId]: prev }))
      const b = await res.json().catch(() => ({}))
      toast.error(b?.error ?? 'Failed to set project lead')
    } else {
      toast.success('Project lead updated')
    }
  }

  async function saveBudget(projectId: string) {
    const value = budgetInput.trim() === '' ? null : Number(budgetInput)
    if (value !== null && (!Number.isFinite(value) || value < 0)) { toast.error('Budget must be zero or more'); return }
    const res = await fetch(`/api/finance/projects/${projectId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ budget: value }),
    })
    if (!res.ok) {
      const b = await res.json().catch(() => ({}))
      toast.error(b?.error ?? 'Failed to save budget')
      return
    }
    setRows((rs) => rs?.map((r) => (r.project_id === projectId ? { ...r, budget: value } : r)) ?? rs)
    setEditingBudget(null)
    toast.success('Budget saved')
  }

  if (rows === null) return <p className="text-sm text-slate-400 text-center py-12">Loading…</p>

  const totals = rows.reduce((t, r) => ({
    committed: t.committed + Number(r.committed),
    paid: t.paid + Number(r.paid) + Number(r.declared_direct ?? 0),
    missing: t.missing + Number(r.paid_missing_receipt),
    vat: t.vat + Number(r.vat_paid),
    wht: t.wht + Number(r.wht_withheld),
  }), { committed: 0, paid: 0, missing: 0, vat: 0, wht: 0 })

  return (
    <div className="space-y-3">
      <ExpenseRegisterBar />
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        {[
          ['Committed', formatMoney(totals.committed)],
          ['Spent (paid + declared)', formatMoney(totals.paid)],
          ['Payments missing a receipt', String(totals.missing)],
          ['VAT paid', formatMoney(totals.vat)],
          ['Withheld', formatMoney(totals.wht)],
        ].map(([l, v]) => (
          <div key={l} className="bg-white rounded-xl border border-slate-200 p-3">
            <p className="text-xs text-slate-500">{l}</p>
            <p className="text-base font-bold text-slate-900 mt-1">{v}</p>
          </div>
        ))}
      </div>

      <div className="bg-white rounded-xl border border-slate-200 overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-slate-500">
            <tr>
              <th className="text-left font-medium px-3 py-2">Project</th>
              <th className="text-left font-medium px-3 py-2">Lead (approves declarations)</th>
              <th className="text-right font-medium px-3 py-2">Budget</th>
              <th className="text-right font-medium px-3 py-2">Committed</th>
              <th className="text-right font-medium px-3 py-2">Paid</th>
              <th className="text-right font-medium px-3 py-2">With receipt</th>
              <th className="text-right font-medium px-3 py-2" title="Payments settled with an accepted declaration instead of a receipt">Declared</th>
              <th className="text-right font-medium px-3 py-2" title="Accepted declarations not linked to a payment request, e.g. paid from site cash">Declared (no payment)</th>
              <th className="text-right font-medium px-3 py-2">Missing receipt</th>
              <th className="text-right font-medium px-3 py-2">Budget left</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.length === 0 && (
              <tr><td colSpan={10} className="text-center text-slate-400 py-10">No projects yet.</td></tr>
            )}
            {rows.map((r) => {
              const direct = Number(r.declared_direct ?? 0)
              const pendingDirect = Number(r.declared_direct_pending ?? 0)
              const left = r.budget == null ? null : Number(r.budget) - Number(r.paid) - Number(r.committed) - direct
              return (
                <tr key={r.project_id}>
                  <td className="px-3 py-2 font-medium text-slate-800">{r.project_name}</td>
                  <td className="px-3 py-2">
                    {canEdit ? (
                      <select
                        value={leads[r.project_id] ?? ''}
                        onChange={(e) => setLead(r.project_id, e.target.value)}
                        className="px-2 py-1 border border-slate-200 rounded-md bg-white"
                      >
                        <option value="">— None —</option>
                        {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                      </select>
                    ) : (
                      people.find((p) => p.id === leads[r.project_id])?.name ?? '—'
                    )}
                  </td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">
                    {editingBudget === r.project_id ? (
                      <span className="inline-flex items-center gap-1">
                        <input
                          type="number" min="0" step="0.01" autoFocus value={budgetInput}
                          onChange={(e) => setBudgetInput(e.target.value)}
                          onKeyDown={(e) => { if (e.key === 'Enter') saveBudget(r.project_id); if (e.key === 'Escape') setEditingBudget(null) }}
                          className="w-28 px-2 py-1 border border-slate-200 rounded-md text-right"
                          placeholder="No budget"
                        />
                        <button onClick={() => saveBudget(r.project_id)} className="px-2 py-1 rounded-md bg-slate-900 text-white">Save</button>
                        <button onClick={() => setEditingBudget(null)} className="px-1 text-slate-400">✕</button>
                      </span>
                    ) : canEdit ? (
                      <button
                        title="Set budget"
                        onClick={() => { setEditingBudget(r.project_id); setBudgetInput(r.budget == null ? '' : String(r.budget)) }}
                        className="text-blue-600 hover:underline"
                      >
                        {r.budget == null ? 'Set budget' : formatMoney(Number(r.budget))}
                      </button>
                    ) : (r.budget == null ? '—' : formatMoney(Number(r.budget)))}
                  </td>
                  <td className="px-3 py-2 text-right">{formatMoney(Number(r.committed))}</td>
                  <td className="px-3 py-2 text-right font-medium">{formatMoney(Number(r.paid))}</td>
                  <td className="px-3 py-2 text-right text-green-700">{formatMoney(Number(r.paid_receipted))}</td>
                  <td className="px-3 py-2 text-right text-sky-700">{formatMoney(Number(r.paid_declared))}</td>
                  <td className="px-3 py-2 text-right text-sky-700">
                    {formatMoney(direct)}
                    {pendingDirect > 0 && <div className="text-[11px] text-slate-400">+{formatMoney(pendingDirect)} awaiting approval</div>}
                  </td>
                  <td className={`px-3 py-2 text-right ${Number(r.paid_missing_receipt) > 0 ? 'text-amber-700 font-semibold' : 'text-slate-400'}`}>
                    {r.paid_missing_receipt}
                  </td>
                  <td className={`px-3 py-2 text-right ${left != null && left < 0 ? 'text-red-600 font-semibold' : ''}`}>
                    {left == null ? '—' : formatMoney(left)}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}
