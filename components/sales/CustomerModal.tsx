'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Modal } from '@/components/ui/modal'
import { Input, Textarea, Select } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import type { Customer } from '@/types/sales'

interface Props {
  open: boolean
  onClose: () => void
  onSaved: (c: Customer) => void
  customer?: Customer | null
  wonLeads: { id: string; name: string; organization: string | null }[]
}

export function CustomerModal(props: Props) {
  return (
    <Modal open={props.open} onClose={props.onClose} title={props.customer ? 'Edit customer' : 'New customer'} size="lg">
      <CustomerForm {...props} />
    </Modal>
  )
}

/** Mounted only while the modal is open, so its state starts fresh each time. */
function CustomerForm({ onClose, onSaved, customer, wonLeads }: Props) {
  const [form, setForm] = useState({
    name: customer?.name ?? '',
    tin: customer?.tin ?? '',
    phone: customer?.phone ?? '',
    email: customer?.email ?? '',
    address: customer?.address ?? '',
    withholds_tax: customer?.withholds_tax ?? false,
    lead_id: customer?.lead_id ?? '',
    notes: customer?.notes ?? '',
  })
  const [busy, setBusy] = useState(false)

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }))

  function fromLead(id: string) {
    const lead = wonLeads.find((l) => l.id === id)
    setForm((f) => ({
      ...f,
      lead_id: id,
      name: f.name || (lead ? lead.organization || lead.name : ''),
    }))
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!form.name.trim()) { toast.error('Customer name is required'); return }
    setBusy(true)
    try {
      const res = await fetch(customer ? `/api/finance/customers/${customer.id}` : '/api/finance/customers', {
        method: customer ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error ?? 'Could not save the customer')
      onSaved(data as Customer)
      toast.success(customer ? 'Customer updated' : 'Customer added')
      onClose()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not save the customer')
    } finally {
      setBusy(false)
    }
  }

  return (
      <form onSubmit={submit} className="p-5 space-y-4">
        {!customer && wonLeads.length > 0 && (
          <Select label="From a won lead (optional)" value={form.lead_id} onChange={(e) => fromLead(e.target.value)}>
            <option value="">— None —</option>
            {wonLeads.map((l) => <option key={l.id} value={l.id}>{l.organization ? `${l.organization} (${l.name})` : l.name}</option>)}
          </Select>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input label="Name *" value={form.name} onChange={set('name')} />
          <Input label="TIN" value={form.tin} onChange={set('tin')} placeholder="9–13 digits" inputMode="numeric" />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input label="Phone" value={form.phone} onChange={set('phone')} />
          <Input label="Email" type="email" value={form.email} onChange={set('email')} />
        </div>
        <Input label="Address" value={form.address} onChange={set('address')} />
        <label className="flex items-start gap-2 text-sm text-slate-700">
          <input type="checkbox" className="mt-0.5" checked={form.withholds_tax}
            onChange={(e) => setForm((f) => ({ ...f, withholds_tax: e.target.checked }))} />
          <span>
            Withholding agent — deducts 3% when paying us
            <span className="block text-xs text-slate-500">Government offices, NGOs and large companies usually are. They give a withholding certificate.</span>
          </span>
        </label>
        <Textarea label="Notes" rows={2} value={form.notes} onChange={set('notes')} />
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
        </div>
      </form>
  )
}
