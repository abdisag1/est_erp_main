/**
 * Minimal Google Sheets v4 client (same service account as Drive).
 * The Google Sheets API must be enabled in the service account's Cloud project.
 *
 * Server-only. Never import from a client component.
 */
import { getAccessToken } from '@/lib/google/drive'

const API = 'https://sheets.googleapis.com/v4/spreadsheets'

export class SheetsError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

async function sheetsFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const token = await getAccessToken()
  const res = await fetch(`${API}/${path}`, {
    ...init,
    headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  })
  if (!res.ok) {
    const text = await res.text()
    const hint = res.status === 403 && text.includes('SERVICE_DISABLED')
      ? 'Google Sheets API is not enabled for the service account project. Enable it in Google Cloud → APIs & Services.'
      : `Google Sheets request failed (${res.status}): ${text.slice(0, 300)}`
    throw new SheetsError(hint, res.status)
  }
  return res
}

export interface SheetProps {
  sheetId: number
  title: string
  index: number
}

export async function listSheets(spreadsheetId: string): Promise<SheetProps[]> {
  const res = await sheetsFetch(`${encodeURIComponent(spreadsheetId)}?fields=sheets.properties(sheetId,title,index)`)
  const body = (await res.json()) as { sheets?: { properties: SheetProps }[] }
  return (body.sheets ?? []).map((s) => s.properties)
}

// Sheets batchUpdate requests are open-ended JSON; keep them loosely typed.
export type SheetRequest = Record<string, unknown>

export async function batchUpdate(spreadsheetId: string, requests: SheetRequest[]): Promise<{ replies?: Record<string, unknown>[] }> {
  if (!requests.length) return {}
  const res = await sheetsFetch(`${encodeURIComponent(spreadsheetId)}:batchUpdate`, {
    method: 'POST',
    body: JSON.stringify({ requests }),
  })
  return res.json()
}

/** Clear a range, e.g. "'03 Mar'!A:Z". */
export async function clearRange(spreadsheetId: string, range: string): Promise<void> {
  await sheetsFetch(`${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}:clear`, {
    method: 'POST',
    body: '{}',
  })
}

/** Write rows starting at a cell. USER_ENTERED so totals can be formulas. */
export async function writeValues(spreadsheetId: string, range: string, values: (string | number | null)[][]): Promise<void> {
  await sheetsFetch(
    `${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`,
    { method: 'PUT', body: JSON.stringify({ range, majorDimension: 'ROWS', values }) },
  )
}

/** Quote a tab title for A1 notation. */
export function a1(title: string, cells: string): string {
  return `'${title.replace(/'/g, "''")}'!${cells}`
}

/**
 * Text typed by staff must stay text in the sheet: anything that would run as
 * a formula (= + - @) or be turned into a number or date (receipt "000123",
 * a phone number) is prefixed with an apostrophe, which Sheets hides.
 */
export function safeText(v: string | null | undefined): string {
  if (!v) return ''
  return /^[=+\-@]/.test(v) || /^[\d\s.,/:-]+$/.test(v) ? `'${v}` : v
}
