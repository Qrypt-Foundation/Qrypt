import { isAddress } from "viem"
import { isPushEndpoint, pushMessage, type PushRecord } from "../src/lib/push-format.js"
import { accountSigned, freshTimestamp, json, signedBody } from "./_account-auth.js"
import { stands } from "./_chain.js"
import { bursting, BURST_MESSAGE, clientIp, moved, RECORDS_LIMIT_MESSAGE, recordsPerAccount, recordsPerIp } from "./_limits.js"
import { fromElsewhere } from "./_network.js"
import { subscribe } from "./_push.js"
import { keepsRecords } from "./_store.js"

export const config = { maxDuration: 30 }

/**
 * Payment-notification subscriptions, read by the push watcher (scripts/push-watcher.ts).
 *
 * POST { record, ts, auth } -> stores the browser's push subscription for the account, if `auth` is { pk, signature }
 *                              with the account's current leanSPHINCS key signing authMessage40 of
 *                              pushMessage(record, ts).
 *
 * Only a deployed account can subscribe, a network (IP address) writes at most RECORDS_IP_LIMIT records a UTC day and an
 * account at most 10 (both shared with recovery), and an account keeps its MAX_SUBSCRIPTIONS newest subscriptions (`_push.ts`).
 *
 * Turning notifications off just unsubscribes in the browser: the push service then answers 410 and the watcher
 * deletes the record.
 */
export async function POST(request: Request): Promise<Response> {
  if (fromElsewhere(request)) return moved()
  if (bursting(request)) return json({ error: BURST_MESSAGE }, 429)
  if (!keepsRecords()) return json({ error: "notifications are not set up on this site" }, 500)
  const body = await signedBody<{ record: PushRecord; ts: unknown; auth: unknown }>(request)
  if (!body) return json({ error: "expected a JSON body" }, 400)
  const { record, ts, auth } = body
  const keys = record?.subscription?.keys
  if (
    !record ||
    record.v !== 1 ||
    !isAddress(record.account) ||
    !isPushEndpoint(record.subscription?.endpoint) ||
    typeof keys?.p256dh !== "string" ||
    typeof keys.auth !== "string" ||
    keys.p256dh.length > 200 ||
    keys.auth.length > 100
  ) {
    return json({ error: "malformed subscription" }, 400)
  }
  if (!freshTimestamp(ts)) return json({ error: "stale or missing timestamp" }, 400)
  const authorized = await accountSigned(record.account, pushMessage(record, ts), auth)
  if (!authorized.ok) return json({ error: authorized.error }, authorized.status)
  if (!(await stands(record.account, authorized.deployed).catch(() => false))) return json({ error: "this account is not set up yet" }, 409)
  if (!recordsPerIp.take(clientIp(request)) || !recordsPerAccount.take(record.account.toLowerCase())) return json({ error: RECORDS_LIMIT_MESSAGE }, 429)
  // Store exactly the fields we validated, nothing else from the request.
  const stored: PushRecord = {
    v: 1,
    account: record.account,
    subscription: { endpoint: record.subscription.endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } },
  }
  try {
    await subscribe(stored)
  } catch {
    return json({ error: "could not reach the store" }, 502)
  }
  return json({ ok: true })
}
