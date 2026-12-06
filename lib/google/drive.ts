/**
 * Minimal Google Drive v3 client for the Finance shared drive.
 *
 * Authenticates as a Google service account (JWT bearer flow, signed with
 * node:crypto — no googleapis dependency). The service account must be added
 * to the Finance shared drive as a Content Manager.
 *
 * Env: GOOGLE_SERVICE_ACCOUNT_JSON — the full JSON key file contents
 *      (or base64 of it, which is easier to paste into Vercel).
 *
 * Server-only. Never import from a client component.
 */
import { createSign } from 'node:crypto'

// Drive for filing; Sheets for the expense register (Sheets API must be enabled).
const SCOPE = 'https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/spreadsheets'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const API = 'https://www.googleapis.com/drive/v3'
const UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3'
const FOLDER_MIME = 'application/vnd.google-apps.folder'

interface ServiceAccount {
  client_email: string
  private_key: string
}

export interface DriveFile {
  id: string
  name: string
  mimeType: string
  webViewLink?: string
}

let cachedToken: { value: string; expiresAt: number } | null = null

export function readServiceAccount(): ServiceAccount | null {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim()
  if (!raw) return null
  const json = raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8')
  const parsed = JSON.parse(json) as ServiceAccount
  if (!parsed.client_email || !parsed.private_key) {
    throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is missing client_email or private_key')
  }
  // Keys pasted through some UIs keep literal "\n" sequences.
  return { ...parsed, private_key: parsed.private_key.replace(/\\n/g, '\n') }
}

export function isDriveConfigured(): boolean {
  return !!process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim()
}

function base64url(input: string | Buffer): string {
  return Buffer.from(input).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')
}

export async function getAccessToken(): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.value

  const sa = readServiceAccount()
  if (!sa) throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is not set')

  const now = Math.floor(Date.now() / 1000)
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const claims = base64url(JSON.stringify({
    iss: sa.client_email,
    scope: SCOPE,
    aud: TOKEN_URL,
    iat: now,
    exp: now + 3600,
  }))
  const signer = createSign('RSA-SHA256')
  signer.update(`${header}.${claims}`)
  const signature = base64url(signer.sign(sa.private_key))

  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${header}.${claims}.${signature}`,
    }),
  })
  if (!res.ok) throw new Error(`Google token request failed (${res.status}): ${await res.text()}`)
  const body = (await res.json()) as { access_token: string; expires_in: number }
  cachedToken = { value: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 }
  return body.access_token
}

async function driveFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const token = await getAccessToken()
  const res = await fetch(url, {
    ...init,
    headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token}` },
  })
  if (!res.ok) throw new Error(`Google Drive request failed (${res.status}): ${await res.text()}`)
  return res
}

/** Read a file or folder's metadata (works inside shared drives). */
export async function getFile(fileId: string): Promise<DriveFile> {
  const params = new URLSearchParams({ fields: 'id,name,mimeType,webViewLink', supportsAllDrives: 'true' })
  const res = await driveFetch(`${API}/files/${encodeURIComponent(fileId)}?${params}`)
  return res.json()
}

/** Find a child folder by name, or create it. Used for the YYYY/MM subfolders. */
export async function ensureFolder(parentId: string, name: string): Promise<DriveFile> {
  const safeName = name.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
  const q = `'${parentId}' in parents and name = '${safeName}' and mimeType = '${FOLDER_MIME}' and trashed = false`
  const params = new URLSearchParams({
    q,
    fields: 'files(id,name,mimeType,webViewLink)',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
    corpora: 'allDrives',
  })
  const found = (await (await driveFetch(`${API}/files?${params}`)).json()) as { files: DriveFile[] }
  if (found.files?.length) return found.files[0]

  const res = await driveFetch(`${API}/files?supportsAllDrives=true&fields=id,name,mimeType,webViewLink`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId] }),
  })
  return res.json()
}

/** Upload a file into a folder (multipart upload, files up to ~5 MB). */
export async function uploadFile(opts: {
  folderId: string
  name: string
  mimeType: string
  data: Buffer
  description?: string
}): Promise<DriveFile> {
  const boundary = `evsp${Date.now().toString(36)}`
  const metadata = JSON.stringify({
    name: opts.name,
    parents: [opts.folderId],
    description: opts.description,
  })
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Type: ${opts.mimeType}\r\n\r\n`),
    opts.data,
    Buffer.from(`\r\n--${boundary}--`),
  ])
  const params = new URLSearchParams({
    uploadType: 'multipart',
    supportsAllDrives: 'true',
    fields: 'id,name,mimeType,webViewLink',
  })
  const res = await driveFetch(`${UPLOAD_API}/files?${params}`, {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body: new Uint8Array(body),
  })
  return res.json()
}

/** Find a file by exact name and MIME type directly inside a folder. */
export async function findFile(parentId: string, name: string, mimeType: string): Promise<DriveFile | null> {
  const safeName = name.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
  const q = `'${parentId}' in parents and name = '${safeName}' and mimeType = '${mimeType}' and trashed = false`
  const params = new URLSearchParams({
    q,
    fields: 'files(id,name,mimeType,webViewLink)',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
    corpora: 'allDrives',
  })
  const found = (await (await driveFetch(`${API}/files?${params}`)).json()) as { files: DriveFile[] }
  return found.files?.[0] ?? null
}

/** Create an empty Google Docs-type file (e.g. a spreadsheet) inside a folder. */
export async function createGoogleFile(parentId: string, name: string, mimeType: string): Promise<DriveFile> {
  const res = await driveFetch(`${API}/files?supportsAllDrives=true&fields=id,name,mimeType,webViewLink`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, mimeType, parents: [parentId] }),
  })
  return res.json()
}
