/**
 * Pure helpers for recording a supplier receipt from Telegram (no grammY or
 * Supabase imports, so they are easy to test). Nobody reads the photo for us:
 * the person types the numbers printed on it.
 */

/** "12,500.50" / "12500" / "12 500" → 12500.5; null when not a positive-or-zero number. */
export function parseAmount(text: string): number | null {
  const clean = text.replace(/[,\s]/g, '').replace(/(etb|birr|br)$/i, '')
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null
  return Number(clean)
}

/**
 * Gregorian date typed as DD/MM/YYYY, DD-MM-YYYY, DD.MM.YYYY or YYYY-MM-DD →
 * "YYYY-MM-DD". Null when invalid or in the future (more than a day ahead).
 */
export function parseReceiptDate(text: string, today: string): string | null {
  const t = text.trim()
  let y: number, m: number, d: number
  let match = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
  if (match) { y = +match[1]; m = +match[2]; d = +match[3] }
  else {
    match = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/)
    if (!match) return null
    d = +match[1]; m = +match[2]; y = +match[3]
  }
  const dt = new Date(Date.UTC(y, m - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null
  const iso = dt.toISOString().slice(0, 10)
  const limit = new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10)
  if (iso > limit || y < 2000) return null
  return iso
}

/** Supplier TIN: digits only, 9–13 long (Ethiopian TINs are 10 digits). */
export function parseTin(text: string): string | null {
  const digits = text.replace(/[\s-]/g, '')
  return /^\d{9,13}$/.test(digits) ? digits : null
}

/** VAT at the standard rate on an amount before VAT, rounded to cents. */
export function standardVat(amountBeforeVat: number, rate = 0.15): number {
  return Math.round(amountBeforeVat * rate * 100) / 100
}

/** Today's date in Addis Ababa (UTC+3, no daylight saving) as YYYY-MM-DD. */
export function addisToday(now = new Date()): string {
  return new Date(now.getTime() + 3 * 3_600_000).toISOString().slice(0, 10)
}

function money(n: number): string {
  return `${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ETB`
}

/** One-line summary used in the chat and the group. */
export function receiptLine(r: { supplier: string; number: string; base: number; vat: number }): string {
  const total = Math.round((r.base + r.vat) * 100) / 100
  return `${r.supplier} · receipt #${r.number} · ${money(total)}${r.vat > 0 ? ` (VAT ${money(r.vat)})` : ' (no VAT)'}`
}

/**
 * Warn when the receipt total and the paid amount differ by more than 1 ETB
 * (rounding), so finance can look before posting.
 */
export function amountMismatch(receiptTotal: number, paidAmount: number): string | null {
  const diff = Math.round((receiptTotal - paidAmount) * 100) / 100
  if (Math.abs(diff) <= 1) return null
  return `⚠️ The receipt total differs from the request (${money(paidAmount)}) by ${money(Math.abs(diff))}. Finance will check it.`
}
