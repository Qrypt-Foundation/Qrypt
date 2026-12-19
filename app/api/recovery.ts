import { del, get, list, put } from "@vercel/blob"
import { isAddress, isHex, size, type Address, type Hex } from "viem"
import { recoveryMessage, type RecoveryRecord } from "../src/lib/recovery-format.js"
import { accountSigned, freshTimestamp, json } from "./_account-auth.js"

/**
 * Face ID recovery blobs. Each record is a recovery phrase's 32 bytes of entropy AES-GCM-encrypted under a key only the user's
 * passkey can derive (WebAuthn PRF), so this store only ever holds ciphertext. One passkey keeps a record per account, so a
 * replaced recovery phrase and the one before it both come back on a restore. Each record is its own blob,
 * `recovery/<id>/<account>.json`, so two writes never overwrite each other's record.
 *
 * GET ?id=<sha-256 of the credential id>  -> { records }, or 404
 * PUT { id, record, ts, auth, member? }   -> adds or replaces the record of `record.account`, if `auth` is that account's
 *                                            current leanSPHINCS key signing authMessage40 of recoveryMessage(id, record, ts).
 *                                            `auth` is { pk, signature }; the server checks the key against the account's
 *                                            onchain signer (api/_account-auth.ts). Nobody can change another account's record.
 *                                            When the id already holds records of other accounts, a new account joins only
 *                                            with `member: { account, auth }`: the same message signed by the current key of
 *                                            an account already recorded under the id. Without it the answer is 403.
 * A record is exactly { v: 2, account, iv (12 bytes), ct (48 bytes: 32 of entropy and the 16-byte tag), prfSalt (16 to 32 bytes) }.
 */
const folder = (id: string) => `recovery/${id}/`
const recordPath = (id: string, account: string) => `${folder(id)}${account.toLowerCase()}.json`
const validId = (id: unknown): id is Hex => typeof id === "string" && /^0x[0-9a-f]{64}$/.test(id)
/** Accounts one passkey can recover. */
export const MAX_RECORDS = 16

const sized = (x: unknown, bytes: number): x is Hex => isHex(x) && size(x) === bytes
/** The wallet's PRF salt is 31 bytes; accept any salt from 16 to 32 bytes. */
const saltSized = (x: unknown): x is Hex => isHex(x) && size(x) >= 16 && size(x) <= 32

/** The record as stored, with no other field, or null if it is not one. */
export function cleanRecord(r: unknown): RecoveryRecord | null {
  const x = r as Partial<RecoveryRecord> | null | undefined
  if (!x || x.v !== 2 || typeof x.account !== "string" || !isAddress(x.account) || !sized(x.iv, 12) || !sized(x.ct, 48) || !saltSized(x.prfSalt)) return null
  return { v: 2, account: x.account, iv: x.iv, ct: x.ct, prfSalt: x.prfSalt }
}

export type Admission = { ok: true; joins: boolean } | { ok: false; status: number; error: string }

/**
 * Whether `account` may write under an id that holds records of `recorded`: its own record always (replace), a new one only
 * below MAX_RECORDS and, unless the id is empty, with a member's co-signature (`member`, already checked to be an account
 * recorded there whose key signed).
 */
export function admit(recorded: Address[], account: Address, member: Address | null): Admission {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
  if (recorded.some((r) => same(r, account))) return { ok: true, joins: false }
  if (recorded.length >= MAX_RECORDS) return { ok: false, status: 409, error: `this passkey already recovers ${MAX_RECORDS} accounts` }
  if (recorded.length && !(member && recorded.some((r) => same(r, member))))
    return { ok: false, status: 403, error: "this passkey recovers other accounts: a new one joins only with a signature from one of them (member)" }
  return { ok: true, joins: true }
}

async function readRecord(path: string): Promise<RecoveryRecord | null> {
  const blob = await get(path, { access: "private", useCache: false })
  if (!blob || blob.statusCode !== 200) return null
  try {
    return cleanRecord(JSON.parse(await new Response(blob.stream).text()))
  } catch {
    return null
  }
}

async function recordedAccounts(id: Hex): Promise<Address[]> {
  const { blobs } = await list({ prefix: folder(id), limit: 1000 })
  return blobs.flatMap((b) => {
    const m = /\/(0x[0-9a-f]{40})\.json$/.exec(b.pathname)
    return m ? [m[1] as Address] : []
  })
}

/** Earlier blobs (`recovery/<id>.json`) held version 1 seeds that no Hegotá wallet reads, so they are not served. */
async function readRecords(id: Hex): Promise<RecoveryRecord[]> {
  const accounts = (await recordedAccounts(id)).slice(0, MAX_RECORDS)
  return (await Promise.all(accounts.map((a) => readRecord(recordPath(id, a))))).filter((r): r is RecoveryRecord => r !== null)
}

export async function GET(request: Request): Promise<Response> {
  const id = new URL(request.url).searchParams.get("id")
  if (!validId(id)) return json({ error: "id must be a 32-byte hex hash" }, 400)
  const records = await readRecords(id)
  return records.length ? json({ records }) : json({ error: "no recovery record for this passkey" }, 404)
}

export async function PUT(request: Request): Promise<Response> {
  let body: { id?: unknown; record?: unknown; ts?: unknown; auth?: unknown; member?: { account?: unknown; auth?: unknown } }
  try {
    body = await request.json()
  } catch {
    return json({ error: "expected a JSON body" }, 400)
  }
  const { id, ts, auth, member } = body
  if (!validId(id)) return json({ error: "id must be a 32-byte hex hash" }, 400)
  const record = cleanRecord(body.record)
  if (!record) return json({ error: "malformed record: expected { v: 2, account, iv: 12 bytes, ct: 48 bytes, prfSalt: 16 to 32 bytes }" }, 400)
  if (!freshTimestamp(ts)) return json({ error: "stale or missing timestamp" }, 400)
  if (member !== undefined && (typeof member?.account !== "string" || !isAddress(member.account))) return json({ error: "member.account must be an address" }, 400)

  // The client signed the record as it sent it; only the cleaned fields are stored.
  const message = recoveryMessage(id, body.record as RecoveryRecord, ts)
  const authorized = await accountSigned(record.account, message, auth)
  if (!authorized.ok) return json({ error: authorized.error }, authorized.status)

  const recorded = await recordedAccounts(id)
  let cosigner: Address | null = null
  if (member && recorded.some((r) => r.toLowerCase() === (member.account as string).toLowerCase())) {
    const signed = await accountSigned(member.account as Address, message, member.auth)
    if (!signed.ok) return json({ error: `member: ${signed.error}` }, signed.status)
    cosigner = member.account as Address
  }
  const admission = admit(recorded, record.account, cosigner)
  if (!admission.ok) return json({ error: admission.error }, admission.status)

  const path = recordPath(id, record.account)
  await put(path, JSON.stringify(record), { access: "private", addRandomSuffix: false, allowOverwrite: true, contentType: "application/json" })
  // Two new accounts joining at once can both pass the count; the one that finds the folder over the limit withdraws.
  if (admission.joins && (await recordedAccounts(id)).length > MAX_RECORDS) {
    await del(path)
    return json({ error: `this passkey already recovers ${MAX_RECORDS} accounts` }, 409)
  }
  return json({ ok: true })
}
