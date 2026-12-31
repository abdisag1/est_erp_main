'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Plus, Pencil, ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Modal } from '@/components/ui/modal'
import { Button } from '@/components/ui/button'
import { Input, Select, Textarea } from '@/components/ui/input'
import { formatMoney } from '@/components/finance/shared'
import {
  runLabel, gregToEth, ETH_MONTHS, computePayslip, payslipNotes, FIELD_NOTES, DEFAULT_PAYROLL_SETTINGS,
  type Employee, type PayrollRun, type PayrollSettings,
} from '@/types/payroll'

export const RUN_STATUS: Record<string, { label: string; cls: string }> = {
  draft: { label: 'Draft', cls: 'bg-amber-50 text-amber-700' },
  finalized: { label: 'Finalised', cls: 'bg-green-50 text-green-700' },
  void: { label: 'Void', cls: 'bg-slate-100 text-slate-500' },
}

async function send(url: string, method: string, body: unknown) {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const d = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(d?.error ?? 'Something went wrong')
  return d
}

export function PayrollModule({ setupError, initialRuns, initialEmployees, people, settings = DEFAULT_PAYROLL_SETTINGS }: {
  setupError: string | null
  initialRuns: PayrollRun[]
  initialEmployees: Employee[]
  people: { id: string; name: string }[]
  settings?: PayrollSettings
}) {
  const router = useRouter()
  const [tab, setTab] = useState<'runs' | 'employees'>(initialEmployees.length ? 'runs' : 'employees')
  const [employees, setEmployees] = useState(initialEmployees)
  const [editing, setEditing] = useState<Employee | 'new' | null>(null)
  // Payroll months are Ethiopian; start on the current one (Addis time).
  const [newMonth, setNewMonth] = useState(() => {
    const e = gregToEth(new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10))
    return { year: e.year, month: Math.min(e.month, 12) }
  })
  const [busy, setBusy] = useState(false)
  const [showInactive, setShowInactive] = useState(false)

  if (setupError) {
    return <div className="bg-white rounded-xl border border-slate-200 p-8 text-center text-sm text-slate-500">{setupError}</div>
  }

  async function startRun() {
    const { year: y, month: m } = newMonth
    setBusy(true)
    try {
      const run = await send('/api/payroll/runs', 'POST', { year: y, month: m })
      router.push(`/dashboard/payroll/${run.id}`)
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not start the payroll') } finally { setBusy(false) }
  }

  const active = employees.filter((e) => e.is_active)
  const shown = showInactive ? employees : active
  const monthlyCost = active.reduce((s, e) => s + Number(e.basic_salary) + Number(e.taxable_allowance) + Number(e.non_taxable_allowance), 0)

  return (
    <div className="space-y-4">
      <div className="flex gap-1 border-b border-slate-200">
        {(['runs', 'employees'] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)}
            className={cn('px-4 py-2 text-sm font-medium border-b-2 -mb-px', tab === t ? 'border-blue-600 text-blue-700' : 'border-transparent text-slate-500 hover:text-slate-700')}>
            {t === 'runs' ? 'Monthly payroll' : `Employees (${active.length})`}
          </button>
        ))}
      </div>

      {tab === 'runs' ? (
        <div className="space-y-4">
          <div className="bg-white rounded-xl border border-slate-200 p-4 flex flex-wrap items-end gap-3">
            <Select label="Month (E.C.)" value={newMonth.month} onChange={(e) => setNewMonth((x) => ({ ...x, month: Number(e.target.value) }))}>
              {ETH_MONTHS.slice(0, 12).map((n, i) => <option key={n} value={i + 1}>{n}</option>)}
            </Select>
            <Input label="Year (E.C.)" type="number" className="w-24" value={newMonth.year}
              onChange={(e) => setNewMonth((x) => ({ ...x, year: Number(e.target.value) }))} />
            <Button onClick={startRun} disabled={busy || !active.length}><Plus className="w-4 h-4 mr-1" /> Start payroll</Button>
            <p className="text-xs text-slate-500 basis-full">
              {active.length
                ? `Includes the ${active.length} active employee${active.length === 1 ? '' : 's'} employed that month. You can then edit days, overtime and deductions.`
                : 'Add employees first (Employees tab).'}
            </p>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            {initialRuns.length === 0 ? (
              <p className="p-6 text-sm text-slate-500 text-center">No payroll yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-xs text-slate-500 text-left border-b border-slate-100">
                      <th className="px-4 py-2 font-medium">Month</th>
                      <th className="px-4 py-2 font-medium">Status</th>
                      <th className="px-4 py-2 font-medium text-right">Gross</th>
                      <th className="px-4 py-2 font-medium text-right">Income tax</th>
                      <th className="px-4 py-2 font-medium text-right">Pension (7% + 11%)</th>
                      <th className="px-4 py-2 font-medium text-right">Net pay</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {initialRuns.map((r) => (
                      <tr key={r.id} className={cn('hover:bg-slate-50', r.status === 'void' && 'text-slate-400')}>
                        <td className="px-4 py-2 font-medium"><Link href={`/dashboard/payroll/${r.id}`} className="hover:underline">{runLabel(r)}</Link></td>
                        <td className="px-4 py-2"><span className={cn('px-2 py-0.5 rounded-full text-xs font-medium', RUN_STATUS[r.status].cls)}>{RUN_STATUS[r.status].label}</span></td>
                        <td className="px-4 py-2 text-right tabular-nums">{money(r.total_gross)}</td>
                        <td className="px-4 py-2 text-right tabular-nums">{money(r.total_tax)}</td>
                        <td className="px-4 py-2 text-right tabular-nums">{money(Number(r.total_pension_employee) + Number(r.total_pension_employer))}</td>
                        <td className="px-4 py-2 text-right tabular-nums font-semibold">{money(r.total_net)}</td>
                        <td className="px-2"><Link href={`/dashboard/payroll/${r.id}`}><ChevronRight className="w-4 h-4 text-slate-400" /></Link></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-sm text-slate-600 mr-auto">Monthly pay before tax: <b>{formatMoney(monthlyCost)}</b></p>
            <label className="flex items-center gap-1.5 text-xs text-slate-500">
              <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Show inactive
            </label>
            <Button size="sm" onClick={() => setEditing('new')}><Plus className="w-3.5 h-3.5 mr-1" /> Add employee</Button>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            {shown.length === 0 ? (
              <p className="p-6 text-sm text-slate-500 text-center">No employees yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-xs text-slate-500 text-left border-b border-slate-100">
                      <th className="px-4 py-2 font-medium">Name</th>
                      <th className="px-4 py-2 font-medium">Position</th>
                      <th className="px-4 py-2 font-medium text-right">Basic salary</th>
                      <th className="px-4 py-2 font-medium text-right">Transport</th>
                      <th className="px-4 py-2 font-medium text-right">House & other</th>
                      <th className="px-4 py-2 font-medium">Pension</th>
                      <th className="px-4 py-2 font-medium">Bank account</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {shown.map((e) => (
                      <tr key={e.id} className={cn(!e.is_active && 'text-slate-400')}>
                        <td className="px-4 py-2 font-medium">{e.full_name}{!e.is_active && ' (inactive)'}</td>
                        <td className="px-4 py-2">{e.position ?? '—'}</td>
                        <td className="px-4 py-2 text-right tabular-nums">{money(e.basic_salary)}</td>
                        <td className="px-4 py-2 text-right tabular-nums">{money(e.non_taxable_allowance)}</td>
                        <td className="px-4 py-2 text-right tabular-nums">{money(e.taxable_allowance)}</td>
                        <td className="px-4 py-2">{e.pension_applies ? 'Yes' : 'No'}</td>
                        <td className="px-4 py-2">{e.bank_account ? `${e.bank_name ?? ''} ${e.bank_account}` : <span className="text-amber-700 text-xs">Missing</span>}</td>
                        <td className="px-2"><button onClick={() => setEditing(e)} className="p-1.5 text-slate-400 hover:text-slate-700"><Pencil className="w-4 h-4" /></button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {editing && (
        <EmployeeModal employee={editing === 'new' ? null : editing} people={people} settings={settings} onClose={() => setEditing(null)}
          onSaved={(e) => {
            setEmployees((list) => [...list.filter((x) => x.id !== e.id), e].sort((a, b) => a.full_name.localeCompare(b.full_name)))
            setEditing(null)
          }} />
      )}
    </div>
  )
}

const money = (n: number) => formatMoney(Number(n)).replace(' ETB', '')

function EmployeeModal({ employee, people, settings, onClose, onSaved }: {
  employee: Employee | null; people: { id: string; name: string }[]; settings: PayrollSettings
  onClose: () => void; onSaved: (e: Employee) => void
}) {
  const e = employee
  const [f, setF] = useState({
    full_name: e?.full_name ?? '', position: e?.position ?? '', profile_id: e?.profile_id ?? '',
    tin: e?.tin ?? '', pension_number: e?.pension_number ?? '', bank_name: e?.bank_name ?? '', bank_account: e?.bank_account ?? '',
    basic_salary: e ? String(e.basic_salary) : '', taxable_allowance: e ? String(e.taxable_allowance) : '0',
    non_taxable_allowance: e ? String(e.non_taxable_allowance) : '0',
    pension_applies: e?.pension_applies ?? true, start_date: e?.start_date ?? '', end_date: e?.end_date ?? '',
    is_active: e?.is_active ?? true, notes: e?.notes ?? '',
  })
  const [saving, setSaving] = useState(false)
  const set = (k: keyof typeof f) => (ev: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setF((x) => ({ ...x, [k]: ev.target.type === 'checkbox' ? (ev.target as HTMLInputElement).checked : ev.target.value }))

  async function save() {
    setSaving(true)
    try {
      const saved = e
        ? await send(`/api/payroll/employees/${e.id}`, 'PATCH', f)
        : await send('/api/payroll/employees', 'POST', f)
      toast.success('Employee saved')
      onSaved(saved as Employee)
    } catch (err) { toast.error(err instanceof Error ? err.message : 'Could not save') } finally { setSaving(false) }
  }

  return (
    <Modal open onClose={onClose} title={e ? `Edit ${e.full_name}` : 'Add an employee'} size="lg">
      <div className="p-5 space-y-3">
        <div className="grid sm:grid-cols-2 gap-3">
          <Input label="Full name *" value={f.full_name} onChange={set('full_name')} />
          <Input label="Position" value={f.position} onChange={set('position')} />
        </div>
        <div className="grid sm:grid-cols-3 gap-3">
          <Input label="Basic salary (monthly) *" inputMode="decimal" value={f.basic_salary} onChange={set('basic_salary')} />
          <Input label="Transport (tax-free)" inputMode="decimal" value={f.non_taxable_allowance} onChange={set('non_taxable_allowance')} />
          <Input label="House & other allowance (taxable)" inputMode="decimal" value={f.taxable_allowance} onChange={set('taxable_allowance')} />
        </div>
        <p className="text-xs text-slate-500">{FIELD_NOTES.non_taxable_allowance}</p>
        <PayPreview f={f} settings={settings} />
        <div className="grid sm:grid-cols-2 gap-3">
          <Input label="TIN" value={f.tin} onChange={set('tin')} />
          <Input label="Pension number" value={f.pension_number} onChange={set('pension_number')} />
          <Input label="Bank" value={f.bank_name} onChange={set('bank_name')} placeholder="e.g. Coopbank" />
          <Input label="Bank account number" value={f.bank_account} onChange={set('bank_account')} />
          <Input label="Start date" type="date" value={f.start_date} onChange={set('start_date')} />
          <Input label="End date" type="date" value={f.end_date} onChange={set('end_date')} />
        </div>
        <Select label="ERP login (optional)" value={f.profile_id} onChange={set('profile_id')}>
          <option value="">— Not linked —</option>
          {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
        <Textarea label="Notes" rows={2} value={f.notes} onChange={set('notes')} />
        <div className="flex flex-wrap gap-4 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" checked={f.pension_applies} onChange={set('pension_applies')} /> Pension applies (7% + 11%)</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={f.is_active} onChange={set('is_active')} /> Active</label>
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <Button size="sm" variant="outline" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save'}</Button>
        </div>
      </div>
    </Modal>
  )
}

/** A full month's pay for the amounts being entered, with the comments on how each follows the proclamation. */
function PayPreview({ f, settings }: {
  f: { basic_salary: string | number; taxable_allowance: string | number; non_taxable_allowance: string | number; pension_applies: boolean }
  settings: PayrollSettings
}) {
  const num = (v: string | number) => Number(String(v).replace(/,/g, '')) || 0
  if (!(num(f.basic_salary) > 0)) return null
  const inputs = {
    basic_salary: num(f.basic_salary), days_worked: settings.days_basis, taxable_allowance: num(f.taxable_allowance),
    non_taxable_allowance: num(f.non_taxable_allowance), overtime: 0, other_taxable: 0, advance_deduction: 0, other_deduction: 0,
    pension_applies: f.pension_applies,
  }
  const p = computePayslip(inputs, settings)
  const m = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return (
    <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-xs text-slate-600">
      <p className="font-medium text-slate-700 mb-1">
        A full month: gross {m(p.gross)} · income tax {m(p.income_tax)} · net pay {m(p.net_pay)}
      </p>
      <ul className="list-disc pl-4 space-y-0.5">
        {payslipNotes({ ...inputs, ...p }, settings).map((n) => <li key={n}>{n}</li>)}
      </ul>
    </div>
  )
}
