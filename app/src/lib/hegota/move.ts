import { isAddress, isHex, size, type Address, type Hex } from "viem"
import { prefix } from "./slots"

/**
 * An unfinished "Replace recovery phrase", kept beside the account it empties: the slot the new phrase is in, and the new
 * account with its first key, which onboarding needs. All public. It is written before the slot and removed once the sweep
 * is included, so a closed tab continues from whatever the chain shows.
 */
export type Move = { slot: number; account: Address; pk: Hex }
const key = (slot: number) => prefix + slot + ".move"

export function readMove(slot: number): Move | null {
  try {
    const m = JSON.parse(localStorage.getItem(key(slot)) ?? "null")
    return m && Number.isSafeInteger(m.slot) && isAddress(m.account) && isHex(m.pk) && size(m.pk) === 40 ? m : null
  } catch {
    return null
  }
}
export const writeMove = (slot: number, move: Move) =>
  localStorage.setItem(key(slot), JSON.stringify(move))
export const clearMove = (slot: number) => localStorage.removeItem(key(slot))
