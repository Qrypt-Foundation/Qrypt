import type { PushRecord } from "../src/lib/push-format.js"
import { update } from "./_store.js"

/**
 * Every push subscription, in one document. The push watcher reads it every minute through the CDN cache, where only the
 * first read after a change is billed. Listing one file per subscription every minute would use the Hobby plan's monthly
 * operations in a day and a half.
 */
export const PUSH_PATH = "push/subscriptions.json"
export interface Subscriptions {
  /** Oldest first. */
  records: PushRecord[]
}

/** Browsers one account notifies. The oldest gives way, since a browser that renews its subscription leaves the old one behind. */
export const MAX_SUBSCRIPTIONS = 8

const sameAccount = (a: PushRecord, b: PushRecord) => a.account.toLowerCase() === b.account.toLowerCase()
export const sameSubscription = (a: PushRecord, b: PushRecord) => sameAccount(a, b) && a.subscription.endpoint === b.subscription.endpoint

/** Adds or renews one: one store read and one write. */
export const subscribe = (record: PushRecord): Promise<void> =>
  update<Subscriptions, void>(PUSH_PATH, (doc) => {
    const others = (doc?.records ?? []).filter((r) => !sameSubscription(r, record))
    const own = others.filter((r) => sameAccount(r, record))
    const oldest = own.slice(0, Math.max(0, own.length + 1 - MAX_SUBSCRIPTIONS))
    return { next: { records: [...others.filter((r) => !oldest.includes(r)), record] }, result: undefined }
  })

/** Removes those the push service reports gone. */
export const unsubscribe = (gone: (record: PushRecord) => boolean): Promise<void> =>
  update<Subscriptions, void>(PUSH_PATH, (doc) => {
    const kept = (doc?.records ?? []).filter((r) => !gone(r))
    return { next: kept.length === (doc?.records.length ?? 0) ? undefined : { records: kept }, result: undefined }
  })
