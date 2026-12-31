'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Plus, Pencil, Download, AlertTriangle, CheckCircle2, Landmark, Wallet } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Modal } from '@/components/ui/modal'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/input'
import { formatMoney } from '@/components/finance/shared'
import { PAYMENT_METHOD_LABELS, type PaymentMethod } from '@/types/finance'
import type { AccountMonth, BankAccount, BankMonth } from '@/lib/finance-bank'

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const ym = (y: number, m: number) => `${y}-${String(m).padStart(2, '0')}`
const COLLECTION_METHODS: Record<string, string> = { bank_transfer: 'Bank transfer', check: 'Cheque', cash: 'Cash', telebirr: 'Telebirr', other: 'Other' }

type Cell = string | number | null | undefined
function csvCell(v: Cell): string {
  if (v == null) return ''
  let s = String(v)
  if (typeof v === 'string' && /^[=+\-@]/.test(s)) s = `'${s}`
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}
function downloadCsv(name: string, header: string[], rows: Cell[][]) {
  const text = '\uFEFF' + [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url; a.download = name; a.click()
  URL.revokeObjectURL(url)
}

async function send(url: string, method: string, body: unknown) {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const d = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(d?.error ?? 'Something went wrong')
  return d
}

export function BankModule({ initialMonth, initial, initialError }: {
  initialMonth: { year: number; month: number }
  initial: BankMonth | null
  initialError: string | null
}) {
  const [month, setMonth] = useState(initialMonth)
  const [data, setData] = useState<BankMonth | null>(initial)
  const [error, setError] = useState<string | null>(initialError)
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState<BankAccount | 'new' | null>(null)
  const [filter, setFilter] = useState<string>('all')

  async function load(y: number, m: number) {
    setMonth({ year: y, month: m })
    setBusy(true)
    try {
      const res = await fetch(`/api/finance/bank?month=${ym(y, m)}`)
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d?.error ?? 'Could not load the month')
      setData(d as BankMonth); setError(null)
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Could not load the month'
      setError(msg); toast.error(msg)
    } finally {
      setBusy(false)
    }
  }
  const reload = () => load(month.year, month.month)

  async function assign(kind: 'payment' | 'collection', id: string, accountId: string) {
    try {
      await send('/api/finance/bank/assign', 'POST', { kind, id, bank_account_id: accountId || null })
      await reload()
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not save') }
  }

  const label = `${MONTHS[month.month - 1]} ${month.year}`
  const tag = ym(month.year, month.month)
  const accounts = data?.accounts ?? []
  const active = accounts.filter((a) => a.account.is_active)
  const nameOf = (id: string | null) => accounts.find((a) => a.account.id === id)?.account.name ?? null
  const shownOut = (data?.out ?? []).filter((r) => filter === 'all' || (filter === 'none' ? !nameOf(r.bank_account_id) : r.bank_account_id === filter))
  const shownIn = (data?.in ?? []).filter((r) => filter === 'all' || (filter === 'none' ? !nameOf(r.bank_account_id) : r.bank_account_id === filter))
  const visibleAccounts = accounts.filter((a) => a.account.is_active || a.recordedIn || a.recordedOut || a.closing)

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <input type="month" value={tag} max={new Date().toISOString().slice(0, 7)}
          onChange={(e) => { const [y, m] = e.target.value.split('-').map(Number); if (y && m) load(y, m) }}
          className="px-3 py-1.5 border border-slate-200 rounded-lg text-sm bg-white" />
        <span className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{label}</span>
        {busy && <span className="text-xs text-slate-400">Loading…</span>}
        <div className="flex-1" />
        {data && (
          <Button size="sm" onClick={() => setEditing('new')}><Plus className="w-3.5 h-3.5 mr-1" /> Add account</Button>
        )}
      </div>

      {!data ? (
        <div className="bg-white rounded-xl border border-slate-200 p-8 text-center text-sm text-slate-500">
          {error ?? 'Could not load the month.'}{' '}
          <button className="text-blue-600 hover:underline" onClick={reload}>Try again</button>
        </div>
      ) : (
        <div className={cn('space-y-5 transition-opacity', busy && 'opacity-60')}>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Tile label="Paid out (recorded)" value={formatMoney(data.totalOut)} hint={`${data.out.length} payments`} />
            <Tile label="Collected (recorded)" value={formatMoney(data.totalIn)} hint={`${data.in.length} collections`} />
            <Tile label="Paid without an account" value={formatMoney(data.unassignedOut)}
              hint={data.unassignedOut ? 'Choose the account below' : 'Every payment has an account'} tone={data.unassignedOut ? 'amber' : 'green'} />
            {(() => {
              const off = accounts.filter((a) => a.difference != null && a.difference !== 0).length
              const open = active.filter((a) => !a.closing && !a.notStarted).length
              return <Tile label="Statements" value={off ? `${off} with a difference` : open ? `${open} to enter` : 'All match'}
                hint="Ending balance vs the ERP" tone={off ? 'red' : open ? 'amber' : 'green'} />
            })()}
          </div>

          {visibleAccounts.length === 0 && (
            <p className="bg-white rounded-xl border border-slate-200 p-6 text-sm text-slate-500 text-center">No accounts yet. Add your bank accounts and cash box.</p>
          )}
          <div className="grid lg:grid-cols-2 gap-4">
            {visibleAccounts.map((a) => (
              <AccountCard key={`${a.account.id}-${tag}`} am={a} year={month.year} month={month.month}
                onEdit={() => setEditing(a.account)} onSaved={reload} />
            ))}
          </div>

          {/* Payments out */}
          <section className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="flex flex-wrap items-center gap-2 px-4 py-3 border-b border-slate-100">
              <h3 className="text-sm font-semibold mr-auto" style={{ color: 'var(--text-primary)' }}>Money out in {label}</h3>
              <Select value={filter} onChange={(e) => setFilter(e.target.value)}>
                <option value="all">All accounts</option>
                {accounts.map((a) => <option key={a.account.id} value={a.account.id}>{a.account.name}</option>)}
                <option value="none">No account</option>
              </Select>
              <button onClick={() => downloadCsv(`money-out_${tag}.csv`,
                ['Date paid', 'Payment ref', 'Paid to', 'Purpose', 'Method', 'Account', 'Amount paid'],
                shownOut.map((r) => [r.date, r.reference, r.payee, r.purpose, r.method ? PAYMENT_METHOD_LABELS[r.method as PaymentMethod] ?? r.method : '', nameOf(r.bank_account_id) ?? '', r.amount]))}
                className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium border border-slate-200 rounded-lg hover:bg-slate-50">
                <Download className="w-3.5 h-3.5" /> CSV
              </button>
            </div>
            <Rows empty="No payments in this month."
              rows={shownOut.map((r) => ({
                id: r.id, date: r.date, ref: r.reference, who: r.payee, what: r.purpose,
                method: r.method ? PAYMENT_METHOD_LABELS[r.method as PaymentMethod] ?? r.method : '—',
                account: r.bank_account_id, amount: r.amount,
              }))}
              accounts={active.map((a) => a.account)} nameOf={nameOf}
              onAssign={(id, acc) => assign('payment', id, acc)} />
          </section>

          {/* Collections in */}
          <section className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="flex flex-wrap items-center gap-2 px-4 py-3 border-b border-slate-100">
              <h3 className="text-sm font-semibold mr-auto" style={{ color: 'var(--text-primary)' }}>Money in during {label}</h3>
              <button onClick={() => downloadCsv(`money-in_${tag}.csv`,
                ['Date received', 'Collection ref', 'Customer', 'Method', 'Account', 'Amount received'],
                shownIn.map((r) => [r.date, r.reference, r.customer, COLLECTION_METHODS[r.method] ?? r.method, nameOf(r.bank_account_id) ?? '', r.amount]))}
                className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium border border-slate-200 rounded-lg hover:bg-slate-50">
                <Download className="w-3.5 h-3.5" /> CSV
              </button>
            </div>
            <Rows empty="No collections in this month."
              rows={shownIn.map((r) => ({
                id: r.id, date: r.date, ref: r.reference, who: r.customer, what: null,
                method: COLLECTION_METHODS[r.method] ?? r.method, account: r.bank_account_id, amount: r.amount,
              }))}
              accounts={active.map((a) => a.account)} nameOf={nameOf}
              onAssign={(id, acc) => assign('collection', id, acc)} />
          </section>
        </div>
      )}

      {editing && (
        <AccountModal account={editing === 'new' ? null : editing} defaultMonth={tag}
          onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload() }} />
      )}
    </div>
  )
}

// ── Account card: the month's balances and the statement figures ───────────
function AccountCard({ am, year, month, onEdit, onSaved }: {
  am: AccountMonth; year: number; month: number; onEdit: () => void; onSaved: () => void
}) {
  const a = am.account
  const [balance, setBalance] = useState(am.closing ? String(am.closing.statement_balance) : '')
  const [out, setOut] = useState(am.closing?.statement_out != null ? String(am.closing.statement_out) : '')
  const [inn, setInn] = useState(am.closing?.statement_in != null ? String(am.closing.statement_in) : '')
  const [note, setNote] = useState(am.closing?.note ?? '')
  const [saving, setSaving] = useState(false)
  const Icon = a.kind === 'cash' ? Wallet : Landmark

  async function save() {
    setSaving(true)
    try {
      await send('/api/finance/bank/closings', 'PUT', {
        bank_account_id: a.id, year, month,
        statement_balance: balance.trim() || null, statement_out: out.trim() || null, statement_in: inn.trim() || null, note,
      })
      toast.success(balance.trim() ? 'Statement figures saved' : 'Statement figures cleared')
      onSaved()
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not save') } finally { setSaving(false) }
  }

  return (
    <section className="bg-white rounded-xl border border-slate-200 overflow-hidden">
      <div className="flex items-start gap-3 px-4 py-3 border-b border-slate-100">
        <Icon className="w-5 h-5 text-slate-400 mt-0.5" />
        <div className="flex-1 min-w-0">
          <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
            {a.name}{!a.is_active && <span className="ml-2 text-xs font-normal text-slate-400">inactive</span>}
          </h3>
          <p className="text-xs text-slate-500">{a.bank}{a.account_number ? ` · ${a.account_number}` : ''}</p>
        </div>
        <button onClick={onEdit} className="p-1.5 text-slate-400 hover:text-slate-700" title="Edit account"><Pencil className="w-4 h-4" /></button>
      </div>

      {am.notStarted ? (
        <p className="px-4 py-4 text-sm text-slate-500">Tracking for this account starts in {a.opening_date?.slice(0, 7)}.</p>
      ) : (
        <div className="px-4 py-3 space-y-3">
          <dl className="text-sm divide-y divide-slate-100">
            <Line label={am.openingSource === 'statement' ? 'Opening (last month’s statement)' : 'Opening balance'}
              value={am.opening} placeholder="Not set" />
            <Line label="+ Money in (collections)" value={am.recordedIn} />
            <Line label="− Money out (payments)" value={-am.recordedOut} />
            <Line label="Expected ending balance" value={am.expectedClosing} strong placeholder="Set an opening balance" />
          </dl>
          {am.opening == null && (
            <p className="text-xs text-amber-700">Edit the account and enter its balance at the start of a month to track it.</p>
          )}

          <div className="bg-slate-50 rounded-lg p-3 space-y-2">
            <p className="text-xs font-semibold text-slate-600">From the {a.kind === 'cash' ? 'cash count' : 'bank statement'}</p>
            <div className="grid grid-cols-3 gap-2">
              <Input label="Ending balance" inputMode="decimal" value={balance} onChange={(e) => setBalance(e.target.value)} placeholder="0.00" />
              <Input label="Total out" inputMode="decimal" value={out} onChange={(e) => setOut(e.target.value)} placeholder="Optional" />
              <Input label="Total in" inputMode="decimal" value={inn} onChange={(e) => setInn(e.target.value)} placeholder="Optional" />
            </div>
            <div className="flex gap-2 items-end">
              <div className="flex-1"><Input label="Note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. bank charges 120" /></div>
              <Button size="sm" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save'}</Button>
            </div>
          </div>

          {am.closing && (
            <div className="space-y-1">
              <Diff label="Ending balance" value={am.difference} positive="more in the bank than the ERP expects" negative="less in the bank than the ERP expects (unrecorded spending or charges?)" />
              <Diff label="Money out" value={am.outDifference} positive="more left the account than recorded" negative="less left the account than recorded" />
              <Diff label="Money in" value={am.inDifference} positive="more came in than recorded" negative="less came in than recorded" />
            </div>
          )}
        </div>
      )}
    </section>
  )
}

function Diff({ label, value, positive, negative }: { label: string; value: number | null; positive: string; negative: string }) {
  if (value == null) return null
  if (value === 0) {
    return <p className="flex items-center gap-1.5 text-xs text-green-700"><CheckCircle2 className="w-3.5 h-3.5" /> {label}: matches</p>
  }
  return (
    <p className="flex items-start gap-1.5 text-xs text-red-600">
      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" />
      <span><b>{label}: {formatMoney(Math.abs(value))}</b> {value > 0 ? positive : negative}</span>
    </p>
  )
}

// ── Movements table with an account picker per row ─────────────────────────
interface Row { id: string; date: string; ref: string | null; who: string | null; what: string | null; method: string; account: string | null; amount: number }
function Rows({ rows, accounts, nameOf, onAssign, empty }: {
  rows: Row[]; accounts: BankAccount[]; nameOf: (id: string | null) => string | null
  onAssign: (id: string, accountId: string) => void; empty: string
}) {
  if (!rows.length) return <p className="px-4 py-3 text-xs text-slate-400">{empty}</p>
  const total = Math.round(rows.reduce((s, r) => s + r.amount, 0) * 100) / 100
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-xs text-slate-500 text-left">
            <th className="px-4 py-1.5 font-medium">Date</th>
            <th className="px-4 py-1.5 font-medium">Reference</th>
            <th className="px-4 py-1.5 font-medium">Who / what</th>
            <th className="px-4 py-1.5 font-medium">Method</th>
            <th className="px-4 py-1.5 font-medium">Account</th>
            <th className="px-4 py-1.5 font-medium text-right">Amount</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((r) => {
            const known = nameOf(r.account)
            return (
              <tr key={r.id}>
                <td className="px-4 py-1.5 whitespace-nowrap">{r.date}</td>
                <td className="px-4 py-1.5 whitespace-nowrap">{r.ref ?? '—'}</td>
                <td className="px-4 py-1.5">
                  <span className="block truncate max-w-xs">{r.who ?? '—'}</span>
                  {r.what && <span className="block truncate max-w-xs text-xs text-slate-400">{r.what}</span>}
                </td>
                <td className="px-4 py-1.5 whitespace-nowrap">{r.method}</td>
                <td className="px-4 py-1.5">
                  <select value={known ? r.account! : ''} onChange={(e) => onAssign(r.id, e.target.value)}
                    className={cn('text-xs border rounded-md px-1.5 py-1 bg-white', known ? 'border-slate-200' : 'border-amber-300 text-amber-700')}>
                    <option value="">{known ? '— None —' : 'Choose…'}</option>
                    {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                </td>
                <td className="px-4 py-1.5 text-right tabular-nums whitespace-nowrap">{formatMoney(r.amount).replace(' ETB', '')}</td>
              </tr>
            )
          })}
        </tbody>
        <tfoot>
          <tr className="border-t border-slate-200 font-semibold">
            <td className="px-4 py-2" colSpan={5}>Total</td>
            <td className="px-4 py-2 text-right tabular-nums">{formatMoney(total).replace(' ETB', '')}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  )
}

// ── Add / edit an account ───────────────────────────────────────────────────
function AccountModal({ account, defaultMonth, onClose, onSaved }: {
  account: BankAccount | null; defaultMonth: string; onClose: () => void; onSaved: () => void
}) {
  const [name, setName] = useState(account?.name ?? '')
  const [kind, setKind] = useState<'bank' | 'cash'>(account?.kind ?? 'bank')
  const [bank, setBank] = useState(account?.bank ?? '')
  const [number, setNumber] = useState(account?.account_number ?? '')
  const [opening, setOpening] = useState(account ? String(account.opening_balance) : '')
  const [openingMonth, setOpeningMonth] = useState(account?.opening_date?.slice(0, 7) ?? defaultMonth)
  const [active, setActive] = useState(account?.is_active ?? true)
  const [saving, setSaving] = useState(false)

  async function save() {
    setSaving(true)
    try {
      const body = {
        name, kind, bank: kind === 'cash' ? bank || 'Cash' : bank, account_number: number,
        opening_balance: opening.trim() || 0, opening_month: openingMonth || null, is_active: active,
      }
      if (account) await send(`/api/finance/bank/accounts/${account.id}`, 'PATCH', body)
      else await send('/api/finance/bank/accounts', 'POST', body)
      toast.success('Account saved')
      onSaved()
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not save') } finally { setSaving(false) }
  }

  return (
    <Modal open onClose={onClose} title={account ? `Edit ${account.name}` : 'Add an account'}>
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <Input label="Name *" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. CBE – main" />
          <Select label="Kind" value={kind} onChange={(e) => setKind(e.target.value as 'bank' | 'cash')}>
            <option value="bank">Bank account</option>
            <option value="cash">Cash / petty cash</option>
          </Select>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Input label={kind === 'cash' ? 'Held by' : 'Bank *'} value={bank} onChange={(e) => setBank(e.target.value)}
            placeholder={kind === 'cash' ? 'e.g. Office' : 'e.g. Commercial Bank of Ethiopia'} />
          <Input label="Account number" value={number} onChange={(e) => setNumber(e.target.value)} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Input label="Tracking starts (month)" type="month" value={openingMonth} onChange={(e) => setOpeningMonth(e.target.value)} />
          <Input label="Balance at the start of that month" inputMode="decimal" value={opening} onChange={(e) => setOpening(e.target.value)} placeholder="0.00" />
        </div>
        <p className="text-xs text-slate-500">Take the balance from the statement: the closing balance of the month before.</p>
        {account && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Active (can be chosen when paying)
          </label>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <Button size="sm" variant="outline" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save'}</Button>
        </div>
      </div>
    </Modal>
  )
}

// ── Pieces ──────────────────────────────────────────────────────────────────
function Tile({ label, value, hint, tone }: { label: string; value: string; hint: string; tone?: 'amber' | 'green' | 'red' }) {
  const color = tone ? { amber: 'text-amber-700', green: 'text-green-700', red: 'text-red-600' }[tone] : ''
  return (
    <div className="bg-white rounded-xl border border-slate-200 p-4">
      <p className="text-xs font-medium text-slate-500">{label}</p>
      <p className={cn('text-lg lg:text-xl font-bold mt-1', color)} style={tone ? undefined : { color: 'var(--text-primary)' }}>{value}</p>
      <p className="text-xs text-slate-400 mt-0.5 truncate">{hint}</p>
    </div>
  )
}

function Line({ label, value, strong, placeholder }: { label: string; value: number | null; strong?: boolean; placeholder?: string }) {
  return (
    <div className={cn('flex justify-between gap-4 py-1.5', strong && 'font-semibold')}>
      <dt>{label}</dt>
      <dd className={cn('tabular-nums', value == null && 'text-slate-400 font-normal')}>{value == null ? placeholder ?? '—' : formatMoney(value)}</dd>
    </div>
  )
}
