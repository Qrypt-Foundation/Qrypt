import { isAddress, type Address, type Hex } from "viem"
import { keep } from "../storage"
import { profile } from "./keys"

/** Every Qrypt Account is one vault slot under this prefix. A slot holds one account of one recovery phrase. */
export const prefix = "qrypt.wallet." + profile + "."

/**
 * What this device remembers, unencrypted, about a slot: which phrase it belongs to (a hash, never the words), which
 * `account'` of that phrase it is, and its address, which the activity list names anyway. "Add account", a restore and a
 * removal find the accounts of one phrase by it without opening their vaults.
 */
export type SlotMeta = { phrase: Hex; path: number; address: Address }
const key = (slot: number) => prefix + slot + ".meta"

export function readMeta(slot: number): SlotMeta | null {
  try {
    const m = JSON.parse(localStorage.getItem(key(slot)) ?? "null")
    return m && /^0x[0-9a-f]{16}$/.test(m.phrase) && Number.isSafeInteger(m.path) && isAddress(m.address)
      ? m
      : null
  } catch {
    return null
  }
}
export const writeMeta = (slot: number, meta: SlotMeta) =>
  keep(localStorage, key(slot), JSON.stringify(meta))
/** Deletes everything this device keeps for a slot, the sealed vault included. */
export function removeSlot(slot: number) {
  for (const k of Object.keys(localStorage))
    if (k.startsWith(prefix + slot + ".")) localStorage.removeItem(k)
}
