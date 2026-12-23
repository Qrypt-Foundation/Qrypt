import { keep } from "../storage"
import { makeVault, type VaultBackend } from "./core"

/**
 * localStorage holds the sealed vault; sessionStorage holds the unlocked data key, so a reload keeps you unlocked but
 * closing the tab (or 15 idle minutes) locks. Other tabs hear about changes through the storage event.
 */
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((l) => l())
const area = (a: "local" | "session") => (a === "local" ? localStorage : sessionStorage)

const webBackend: VaultBackend = {
  read: async <T,>(a: "local" | "session", key: string) => {
    const raw = area(a).getItem(key)
    return raw ? (JSON.parse(raw) as T) : undefined
  },
  write: async (a, key, value) => {
    keep(area(a), key, JSON.stringify(value))
    notify()
  },
  remove: async (a, key) => {
    area(a).removeItem(key)
    notify()
  },
  keys: async (a, prefix) => Object.keys(area(a)).filter((key) => key.startsWith(prefix)),
  subscribe(listener) {
    listeners.add(listener)
    window.addEventListener("storage", listener)
    return () => {
      listeners.delete(listener)
      window.removeEventListener("storage", listener)
    }
  },
}

export const webVault = makeVault(webBackend)

/**
 * In the extension the sealed vault stays in the extension origin's localStorage (every extension page sees it), but
 * the unlocked key moves to chrome.storage.session: memory only, shared by the popup, the wallet tab and the dapp
 * approval window, so unlocking once covers all of them, and gone when the browser closes.
 */
const extensionBackend: VaultBackend = {
  read: async <T,>(a: "local" | "session", key: string) =>
    a === "local" ? webBackend.read<T>(a, key) : ((await chrome.storage.session.get(key))[key] as T | undefined),
  write: (a, key, value) => (a === "local" ? webBackend.write(a, key, value) : chrome.storage.session.set({ [key]: value })),
  remove: (a, key) => (a === "local" ? webBackend.remove(a, key) : chrome.storage.session.remove(key)),
  keys: async (a, prefix) =>
    a === "local" ? webBackend.keys(a, prefix) : Object.keys(await chrome.storage.session.get(null)).filter((key) => key.startsWith(prefix)),
  subscribe(listener) {
    const stopLocal = webBackend.subscribe(listener)
    chrome.storage.onChanged.addListener(listener)
    return () => {
      stopLocal()
      chrome.storage.onChanged.removeListener(listener)
    }
  },
}

/** Account `n`'s vault under a wallet's storage prefix. All accounts of the prefix lock together. */
export function accountVault(prefix: string, n: number) {
  return makeVault(location.protocol === "chrome-extension:" ? extensionBackend : webBackend, prefix + n, prefix)
}
