import type { Hex } from "viem"
import { profile } from "./keys"

/** Every Qrypt Account is one vault slot under this prefix. A slot holds one account of one recovery phrase. */
export const prefix = "qrypt.wallet." + profile + "."

/**
 * What this device remembers, unencrypted, about a slot: which phrase it belongs to (a hash, never the words) and which
 * `account'` of that phrase it is, so "Add account" takes the next one without opening the other vaults.
 */
export type SlotMeta = { phrase: Hex; path: number }
const key = (slot: number) => prefix + slot + ".meta"

export function readMeta(slot: number): SlotMeta | null {
  try {
    const m = JSON.parse(localStorage.getItem(key(slot)) ?? "null")
    return m && /^0x[0-9a-f]{16}$/.test(m.phrase) && Number.isSafeInteger(m.path)
      ? m
      : null
  } catch {
    return null
  }
}
export const writeMeta = (slot: number, meta: SlotMeta) =>
  localStorage.setItem(key(slot), JSON.stringify(meta))
