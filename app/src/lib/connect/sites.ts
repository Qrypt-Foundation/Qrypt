import type { Address } from "viem"
import { profile } from "@/lib/hegota/profile"

/** Where the extension's background worker keeps the sites connected on this network, as `{ [origin]: account }`. */
const CONNECTED = "connected." + profile

/** Disconnects every site from accounts this device no longer holds. The website keeps no such list. */
export async function forgetSites(accounts: Address[]) {
  if (location.protocol !== "chrome-extension:") return
  const sites = ((await chrome.storage.local.get(CONNECTED))[CONNECTED] ?? {}) as Record<string, string>
  const gone = accounts.map((a) => a.toLowerCase())
  await chrome.storage.local.set({
    [CONNECTED]: Object.fromEntries(Object.entries(sites).filter(([, a]) => !gone.includes(a.toLowerCase()))),
  })
}
