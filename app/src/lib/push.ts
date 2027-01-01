import type { Address } from "viem"
import { isIos, isStandalone } from "@/hooks/use-media-query"
import { pushMessage, type PushRecord } from "@/lib/push-format"
import { profile } from "@/lib/hegota/profile"
import { keep } from "@/lib/storage"
import { api } from "@/lib/api"
import { VAPID_PUBLIC_KEY } from "@/lib/site"
import type { Auth } from "@/lib/wallet/driver"

/**
 * Payment notifications: the browser's push subscription, registered with /api/push under the account key's signature. The
 * browser has one for the whole site, so every account with notifications on shares it. What each was registered with is
 * kept here, so turning one off, which ends the subscription, does not turn off the rest: they register anew.
 */
const ON = profile + ".push"
/** Account to the endpoint it is registered with. */
function registered(): Record<string, string> {
  try {
    return (JSON.parse(localStorage.getItem(ON) ?? "{}") as Record<string, string>) ?? {}
  } catch {
    return {}
  }
}
const register = (all: Record<string, string>) => keep(localStorage, ON, JSON.stringify(all))
const lower = (a: Address) => a.toLowerCase()

export type PushAvailability =
  | { kind: "ready"; subscribed: boolean }
  | { kind: "needs-install" } // iPhone Safari: push only works in the home-screen app
  | { kind: "blocked" } // the user said no; only browser settings can undo it
  | { kind: "unsupported" }

const supported = () =>
  "serviceWorker" in navigator &&
  "PushManager" in window &&
  "Notification" in window

export async function pushAvailability(
  account: Address
): Promise<PushAvailability> {
  if (isIos() && !isStandalone()) return { kind: "needs-install" }
  if (!supported()) return { kind: "unsupported" }
  if (Notification.permission === "denied") return { kind: "blocked" }
  const registration = await navigator.serviceWorker.getRegistration()
  const subscription = await registration?.pushManager.getSubscription()
  return {
    kind: "ready",
    subscribed:
      !!subscription &&
      Notification.permission === "granted" &&
      lower(account) in registered(),
  }
}

const fromBase64Url = (s: string) =>
  Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
    c.charCodeAt(0)
  )

/** Must run from a tap: iOS only shows the permission prompt in response to one. */
export async function enablePush(
  account: Address,
  authorize: (message: string) => Promise<Auth>
): Promise<void> {
  const permission = await Notification.requestPermission()
  if (permission !== "granted")
    throw new Error("Notifications weren't allowed.")
  await subscribe(account, authorize)
  const registration = await navigator.serviceWorker.ready
  await registration.showNotification("Payment notifications are on", {
    body: "You'll hear from Qrypt when money arrives.",
    icon: "/icons/icon-192.png",
    tag: "qrypt-push-on",
  })
}

async function subscribe(
  account: Address,
  authorize: (message: string) => Promise<Auth>
) {
  const registration = await navigator.serviceWorker.ready
  const subscription =
    (await registration.pushManager.getSubscription()) ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: fromBase64Url(VAPID_PUBLIC_KEY),
    }))
  const { endpoint, keys } = subscription.toJSON()
  if (!endpoint || !keys?.p256dh || !keys.auth)
    throw new Error("The browser returned an incomplete push subscription.")

  const record: PushRecord = {
    v: 1,
    account,
    subscription: { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } },
  }
  const ts = Date.now()
  const auth = await authorize(pushMessage(record, ts))
  const res = await api("/api/push", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ record, ts, auth }),
  })
  if (!res.ok)
    throw new Error(
      ((await res.json().catch(() => ({}))) as { error?: string }).error ??
        `couldn't register (${res.status})`
    )
  register({ ...registered(), [lower(account)]: endpoint })
}

/**
 * Turns notifications off for `accounts`, if they are on. That ends the browser's subscription: the push service then
 * answers 410 to the watcher, which deletes the records. The other accounts are left as they were, to `renewPush`.
 */
export async function silencePush(accounts: Address[]): Promise<void> {
  const all = registered()
  const off = accounts.map(lower).filter((a) => a in all)
  if (!off.length) return
  register(Object.fromEntries(Object.entries(all).filter(([a]) => !off.includes(a))))
  if (!supported()) return
  const registration = await navigator.serviceWorker.getRegistration()
  await (await registration?.pushManager.getSubscription())?.unsubscribe()
}

/** Registers an account whose notifications are on with the subscription the browser has now. Costs a signature only then. */
export async function renewPush(
  account: Address,
  authorize: (message: string) => Promise<Auth>
): Promise<void> {
  const endpoint = registered()[lower(account)]
  if (!endpoint || !supported() || Notification.permission !== "granted") return
  const registration = await navigator.serviceWorker.getRegistration()
  if (!registration) return
  const now = await registration.pushManager.getSubscription()
  if (now?.endpoint !== endpoint) await subscribe(account, authorize)
}
