'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { CalendarClock, ChevronDown, ChevronUp, Send, CheckCircle2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { formatMoney } from '@/components/finance/shared'

type Kind = 'receipt_missing' | 'declaration_to_approve' | 'declaration_to_accept' | 'payment_to_post'

interface Item {
  kind: Kind
  id: string
  reference: string
  amount: number
  label: string
  date: string
  overdue: boolean
}

interface MonthEnd {
  clock: { monthName: string; closesOn: string; daysLeft: number; day: number }
  countdown: string
  mine: Item[]
  team: Partial<Record<Kind, number>> | null
}

const KIND_TEXT: Record<Kind, { title: string; action: string }> = {
  receipt_missing: { title: 'Paid without a receipt', action: 'Add the receipt or declare it' },
  declaration_to_approve: { title: 'Declarations to approve', action: 'Approve as project lead' },
  declaration_to_accept: { title: 'Declarations to accept', action: 'Accept for finance' },
  payment_to_post: { title: 'Paid, ready to post', action: 'Post to the books' },
}
const KINDS = Object.keys(KIND_TEXT) as Kind[]

/**
 * Month-end countdown (VAT is filed monthly) with the signed-in user's open
 * items. Clicking an item opens the payment, or the Declarations tab.
 */
export function MonthEndBanner({ role, onOpenRequest, onOpenDeclarations }: {
  role: string
  onOpenRequest: (id: string) => void
  onOpenDeclarations: () => void
}) {
  const [data, setData] = useState<MonthEnd | null>(null)
  const [open, setOpen] = useState(false)
  const [sending, setSending] = useState(false)
  const canSend = ['admin', 'finance_manager'].includes(role)

  useEffect(() => {
    let cancelled = false
    fetch('/api/finance/month-end')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!cancelled && d) setData(d) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [])

  async function sendNow() {
    if (!confirm('Send every person their open items now (in-app and Telegram)?')) return
    setSending(true)
    try {
      const r = await fetch('/api/finance/month-end', { method: 'POST' })
      const b = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(b?.error ?? 'Failed to send reminders')
      toast.success(`Reminders sent to ${b.recipients} ${b.recipients === 1 ? 'person' : 'people'} (${b.items} open items)`)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to send reminders')
    } finally {
      setSending(false)
    }
  }

  if (!data) return null
  const { clock, mine, team } = data
  const overdue = mine.filter((i) => i.overdue).length
  const urgent = overdue > 0 || (mine.length > 0 && clock.daysLeft < 5)
  const tone = mine.length === 0
    ? 'border-green-200 bg-green-50'
    : urgent ? 'border-red-200 bg-red-50' : 'border-amber-200 bg-amber-50'
  const teamTotal = team ? Object.values(team).reduce((s, n) => s + (n ?? 0), 0) : 0

  return (
    <div className={cn('rounded-xl border p-3', tone)}>
      <div className="flex flex-wrap items-center gap-3">
        {mine.length === 0
          ? <CheckCircle2 className="w-5 h-5 text-green-600 shrink-0" />
          : <CalendarClock className={cn('w-5 h-5 shrink-0', urgent ? 'text-red-600' : 'text-amber-600')} />}
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-slate-900">
            {data.countdown}
            <span className="font-normal text-slate-500"> · VAT is filed from expenses completed by {clock.closesOn}</span>
          </p>
          <p className="text-xs text-slate-600">
            {mine.length === 0
              ? 'Nothing open for you. Thank you.'
              : <>You have <strong>{mine.length}</strong> open item{mine.length === 1 ? '' : 's'}
                  {overdue ? <>, <strong className="text-red-700">{overdue} from an earlier month</strong></> : null}.</>}
            {team && teamTotal > 0 && (
              <> Company: {KINDS.filter((k) => team[k]).map((k) => `${team[k]} ${KIND_TEXT[k].title.toLowerCase()}`).join(' · ')}.</>
            )}
          </p>
        </div>
        {canSend && (
          <Button variant="outline" size="sm" onClick={sendNow} disabled={sending}>
            <Send className="w-3.5 h-3.5 mr-1" /> {sending ? 'Sending…' : 'Send reminders now'}
          </Button>
        )}
        {mine.length > 0 && (
          <button onClick={() => setOpen((o) => !o)} className="text-xs font-medium text-slate-700 inline-flex items-center gap-1">
            {open ? <>Hide <ChevronUp className="w-3.5 h-3.5" /></> : <>Show <ChevronDown className="w-3.5 h-3.5" /></>}
          </button>
        )}
      </div>

      {open && mine.length > 0 && (
        <div className="mt-3 space-y-3">
          {KINDS.filter((k) => mine.some((i) => i.kind === k)).map((k) => (
            <div key={k}>
              <p className="text-xs font-semibold text-slate-700 mb-1">{KIND_TEXT[k].title} — {KIND_TEXT[k].action}</p>
              <ul className="bg-white rounded-lg border border-slate-200 divide-y divide-slate-100">
                {mine.filter((i) => i.kind === k).map((i) => (
                  <li key={`${k}-${i.id}`}>
                    <button
                      onClick={() => (k.startsWith('declaration') ? onOpenDeclarations() : onOpenRequest(i.id))}
                      className="w-full flex items-center gap-3 px-3 py-2 text-xs text-left hover:bg-slate-50"
                    >
                      <span className="font-mono text-slate-700">{i.reference}</span>
                      <span className="flex-1 truncate text-slate-500">{i.label}</span>
                      <span className="text-slate-400">{i.date}</span>
                      {i.overdue && <span className="text-[10px] font-semibold text-red-700 bg-red-100 rounded px-1.5 py-0.5">LATE</span>}
                      <span className="font-medium text-slate-800">{formatMoney(i.amount)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
