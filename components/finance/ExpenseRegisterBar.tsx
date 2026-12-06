'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { FileSpreadsheet, RefreshCw, ExternalLink, AlertTriangle } from 'lucide-react'
import { Button } from '@/components/ui/button'

interface RegisterRow { year: number; url: string; last_synced_at: string | null; last_error: string | null }
interface Status { configured: boolean; currentYear: number; registers: RegisterRow[] }

function thisMonth(): string {
  const d = new Date(Date.now() + 3 * 60 * 60 * 1000) // Addis Ababa
  return d.toISOString().slice(0, 7)
}

/** Link to the Google Sheets expense register, with a manual "Sync now". */
export function ExpenseRegisterBar() {
  const [status, setStatus] = useState<Status | null>(null)
  const [month, setMonth] = useState(thisMonth())
  const [busy, setBusy] = useState(false)

  async function load() {
    const r = await fetch('/api/finance/expense-register')
    if (r.ok) setStatus(await r.json())
  }

  useEffect(() => {
    let cancelled = false
    fetch('/api/finance/expense-register')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!cancelled && d) setStatus(d) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [])

  async function sync() {
    setBusy(true)
    try {
      const r = await fetch('/api/finance/expense-register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ month }),
      })
      const b = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(b?.error ?? 'Sync failed')
      const count = Object.values((b.rows ?? {}) as Record<string, number>)[0] ?? 0
      toast.success(`Expense register updated: ${count} item${count === 1 ? '' : 's'} in ${month}`)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Sync failed')
    } finally {
      setBusy(false)
      void load()
    }
  }

  if (!status) return null
  const year = Number(month.slice(0, 4)) || status.currentYear
  const reg = status.registers.find((r) => r.year === year)

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-3 flex flex-wrap items-center gap-3">
      <FileSpreadsheet className="w-5 h-5 text-emerald-600 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-slate-900">Expense register (Google Sheets)</p>
        <p className="text-xs text-slate-500">
          {!status.configured
            ? 'Google Drive is not configured for this deployment.'
            : reg
              ? <>
                  Expense Register {year}
                  {reg.last_synced_at ? ` · updated ${new Date(reg.last_synced_at).toLocaleString()}` : ' · not synced yet'}
                  . Updates itself after each payment, receipt and declaration.
                </>
              : `No register for ${year} yet. Sync once to create it in 02 – Budgeting & Reporting.`}
        </p>
        {reg?.last_error && (
          <p className="text-xs text-red-600 mt-1 flex items-start gap-1">
            <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" /> Last sync failed: {reg.last_error}
          </p>
        )}
      </div>
      {reg && (
        <a href={reg.url} target="_blank" rel="noreferrer"
          className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline">
          Open sheet <ExternalLink className="w-3.5 h-3.5" />
        </a>
      )}
      {status.configured && (
        <div className="flex items-center gap-2">
          <input type="month" value={month} max={thisMonth()} onChange={(e) => setMonth(e.target.value)}
            className="px-2 py-1.5 border border-slate-200 rounded-md text-xs" aria-label="Month to sync" />
          <Button variant="outline" onClick={sync} disabled={busy || !month}>
            <RefreshCw className={`w-3.5 h-3.5 mr-1 ${busy ? 'animate-spin' : ''}`} />
            {busy ? 'Syncing…' : 'Sync now'}
          </Button>
        </div>
      )}
    </div>
  )
}
