import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { profiles, restore, seal, type Profile } from "./profile.ts"
export const dir = new URL("../../../.qpay/daisugi-first-payment-v1/", import.meta.url)
export const path = (name: string) => new URL(name, dir)
export const write = (name: string, data: string | Uint8Array) =>
  writeFileSync(path(name), data, { flag: "wx", mode: 0o600 })
async function key() {
  return crypto.subtle.importKey("raw", new Uint8Array(readFileSync(path("unlock.bin"))), "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ])
}
export async function load(profile: Profile) {
  const w = await restore(JSON.parse(readFileSync(path(profile + ".json"), "utf8")), await key())
  if (w.profile !== profile) throw Error("Incorrect file")
  return w
}
export async function init() {
  mkdirSync(dir, { mode: 0o700 })
  write("unlock.bin", crypto.getRandomValues(new Uint8Array(32)))
  for (const profile of profiles) write(profile + ".json", JSON.stringify(await seal(profile, await key())))
}
