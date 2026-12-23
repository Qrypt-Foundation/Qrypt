import { isAddress, isHex, size, type Address, type Hex } from "viem"
import { keep } from "../storage"
import { prefix } from "./slots"

/**
 * An unfinished "Replace recovery phrase", kept beside the account it empties, so a closed tab continues from whatever the
 * chain shows: the new account and its first key, which onboarding needs. It names the account and not its slot, since a
 * slot can be emptied and used again. It ends when the sweep is included, or when this device no longer holds the account.
 */
export type Move = { account: Address; pk: Hex }
const key = (slot: number) => prefix + slot + ".move"

export function readMove(slot: number): Move | null {
  try {
    const m = JSON.parse(localStorage.getItem(key(slot)) ?? "null")
    return m && isAddress(m.account) && isHex(m.pk) && size(m.pk) === 40 ? m : null
  } catch {
    return null
  }
}
export const writeMove = (slot: number, move: Move) =>
  keep(localStorage, key(slot), JSON.stringify(move))
export const clearMove = (slot: number) => localStorage.removeItem(key(slot))
