import { concat, keccak256, slice, toHex, type Hex } from "viem"
import type { VaultApi } from "@/lib/vault/core"
import { daisugiLean as spec } from "../../../../packages/protocol/src/profiles"
import { open, seal, type Sealed, fromHex, passwordKey, random } from "@/lib/vault/core"
import { identity, profile, genesis, chainId } from "./account"

export const exclusive = <T>(fn: () => Promise<T>) => navigator.locks.request(profile, fn)
function derive(seed: Hex, digest?: Hex) {
  return new Promise<{ pk: Hex; signature?: Hex }>((resolve, reject) => {
    const worker = new Worker(new URL("./signer.worker.ts", import.meta.url), {
      type: "module",
    })
    const finish = () => {
      clearTimeout(timeout)
      worker.terminate()
    }
    const timeout = setTimeout(() => {
      finish()
      reject(Error("Signer timed out."))
    }, 15000)
    worker.onmessage = ({ data }) => {
      finish()
      if (data.error) reject(Error(data.error))
      else resolve(data)
    }
    worker.onerror = () => {
      finish()
      reject(Error("Could not start the local signer."))
    }
    worker.postMessage({ seed, digest })
  })
}
// Encrypted vault payload = original public key || current private seed.
// Account objects contain only public identity data.
async function describe(record: Hex) {
  if (record.length !== 130) throw Error("Invalid wallet record.")
  return {
    ...identity(slice(record, 0, 32)),
    pk: (await derive(slice(record, 32))).pk,
  }
}
export type Account = Awaited<ReturnType<typeof describe>>
async function fresh() {
  const seed = toHex(random(32))
  return concat([(await derive(seed)).pk, seed])
}
// Bind sealed records and portable backups to the exact account and signing rules.
const domain = [profile, chainId, genesis, spec.network.envelope, spec.signer, spec.accountTemplate, spec.verifierHash].join("/")
const binding = keccak256(toHex(domain))
const sealRecord = (record: Hex) => concat([binding, record])
export function keyring(leanVault: VaultApi) {
  const store = leanVault.keyStore
  async function read(pending = false) {
    const record = await (pending ? store.pending.get() : store.seed())
    if (!record) throw Error("Unlock the wallet first.")
    if (slice(record, 0, 32) !== binding) throw Error("Unsupported wallet version. Signing disabled.")
    return slice(record, 32)
  }
  async function current() {
    return describe(await read())
  }
  async function install(record: Hex, protection: Parameters<typeof leanVault.create>[0]) {
    return exclusive(async () => {
      if ((await leanVault.state()) !== "none") throw Error("A lean wallet already exists in this browser.")
      await leanVault.create(protection, sealRecord(record))
    })
  }
  const counter = (pk: Hex) => profile + ".count." + keccak256(pk)
  function used(pk: Hex) {
    const count = Number(localStorage.getItem(counter(pk)) ?? 0)
    if (!Number.isSafeInteger(count) || count < 0) throw Error("Invalid local signing count.")
    return count
  }
  // Caller holds the profile's Web Lock. This is a per-device devnet guard only.
  async function sign(account: Account, digest: Hex, pending = false) {
    const record = await read(pending)
    const key = slice(record, 32)
    if (slice(record, 0, 32) !== account.original || (await derive(key)).pk !== account.pk)
      throw Error("Account changed. Refresh and review again.")
    const count = used(account.pk)
    if (count >= 2 ** 20) throw Error("Local signing limit reached.")
    localStorage.setItem(counter(account.pk), String(count + 1))
    const result = await derive(key, spec.message(digest))
    if (result.pk !== account.pk || !result.signature || (await read(pending)) !== record) throw Error("Signing key changed.")
    return spec.proof(result.signature)
  }
  async function replacement(account: Account) {
    return exclusive(async () => {
      if ((await current()).pk !== account.pk) throw Error("Refresh this account.")
      if (!(await store.pending.get())) await store.pending.set(sealRecord(concat([account.original, toHex(random(32))])))
      const next = await describe(await read(true))
      if (next.address !== account.address || next.pk === account.pk) throw Error("Invalid replacement.")
      return next
    })
  }
  async function reconcile(account: Account, pk: Hex) {
    if (pk === account.pk) return account
    return exclusive(async () => {
      const saved = await current()
      if (saved.address !== account.address) throw Error("Wallet changed.")
      if (saved.pk === pk) return saved
      if (await store.pending.get()) {
        const next = await describe(await read(true))
        if (next.pk === pk && next.address === account.address) {
          await leanVault.promotePending()
          return next
        }
      }
      throw Error("This key no longer controls the account. Restore the latest backup.")
    })
  }
  const aad = new TextEncoder().encode(domain)
  async function backup(password: string, pending = false) {
    if (password.length < 10) throw Error("Use at least 10 characters.")
    const record = await read(pending)
    const account = await describe(record)
    const salt = random(16),
      iv = random(12)
    const key = await passwordKey(password, salt, 600000)
    const payload = concat([record, toHex(used(account.pk), { size: 4 })])
    const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad }, key, fromHex(payload))
    const file = {
      profile,
      salt: toHex(salt),
      iv: toHex(iv),
      data: toHex(new Uint8Array(sealed)),
    }
    const url = URL.createObjectURL(new Blob([JSON.stringify(file)], { type: "application/json" }))
    const a = document.createElement("a")
    a.href = url
    a.download = "qrypt-lean-" + account.address.slice(2, 10) + "-" + keccak256(account.pk).slice(2, 10) + ".json"
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  async function unpack(file: File, password: string) {
    if (file.size > 4096) throw Error("Invalid lean backup.")
    const value = JSON.parse(await file.text())
    if (
      value?.profile !== profile ||
      !/^0x[\da-f]{32}$/.test(value.salt) ||
      !/^0x[\da-f]{24}$/.test(value.iv) ||
      !/^0x[\da-f]{168}$/.test(value.data)
    )
      throw Error("Select a Qrypt Daisugi leanSPHINCS backup.")
    const key = await passwordKey(password, fromHex(value.salt), 600000)
    const plain = await crypto.subtle
      .decrypt({ name: "AES-GCM", iv: fromHex(value.iv), additionalData: aad }, key, fromHex(value.data))
      .catch(() => {
        throw Error("Incorrect password or changed backup.")
      })
    const payload = toHex(new Uint8Array(plain))
    const record = slice(payload, 0, 64)
    const account = await describe(record)
    const count = Number(slice(payload, 64))
    await exclusive(async () => localStorage.setItem(counter(account.pk), String(Math.max(used(account.pk), count))))
    return { account, record }
  }
  async function wrapRecovery(key: CryptoKey, account: Account) {
    const record = await read()
    const saved = await describe(record)
    if (saved.address !== account.address || saved.pk !== account.pk) throw Error("Key changed. Refresh before saving recovery.")
    return seal(key, fromHex(concat([sealRecord(record), toHex(used(saved.pk), { size: 4 })])))
  }
  async function openRecovery(key: CryptoKey, sealed: Sealed) {
    const payload = toHex(await open(key, sealed))
    if (payload.length !== 202 || slice(payload, 0, 32) !== binding) throw Error("Recovery belongs to another wallet version.")
    const record = slice(payload, 32, 96)
    const account = await describe(record)
    const count = Number(slice(payload, 96))
    await exclusive(async () => localStorage.setItem(counter(account.pk), String(Math.max(used(account.pk), count))))
    return { account, record }
  }
  return { wrapRecovery, openRecovery, current, replacement, reconcile, sign, backup, unpack, install, fresh }
}
export type Keyring = ReturnType<typeof keyring>
