import { concat, keccak256, toHex, slice, type Hex } from "viem"
import { fromHex, passwordKey, random, type VaultApi } from "../vault/core"
import { hegota } from "../../../../packages/protocol/src/hegota-network"
import type { HegotaTx } from "../../../../packages/protocol/src/hegota"
import { identity } from "../../../../packages/protocol/src/hegota-account"
export const profile = "qrypt-hegota-0-58942c65b3-5646-v1"
const binding = keccak256(toHex([profile, hegota.chainId, hegota.genesis].join("/")))
export const exclusive = <T>(fn: () => Promise<T>) => navigator.locks.request(profile, fn)
function derive(seed: Hex, tx?: HegotaTx) {
  return new Promise<{ pk: Hex; tx?: HegotaTx }>((resolve, reject) => {
    const w = new Worker(new URL("./signer.worker.ts", import.meta.url), { type: "module" })
    const close = () => {
      clearTimeout(timer)
      w.terminate()
    }
    const timer = setTimeout(() => {
      close()
      reject(Error("Hegotá signer timed out."))
    }, 120000)
    w.onerror = () => {
      close()
      reject(Error("Hegotá signer unavailable."))
    }
    w.onmessage = ({ data }) => {
      close()
      if (data.error) reject(Error(data.error))
      else resolve(data)
    }
    w.postMessage({ seed, tx })
  })
}
export function keys(vault: VaultApi) {
  let cached: { pk: Hex; address: Hex; runtime: Hex; id: Hex } | undefined
  async function describe(seed: Hex) {
    const id = keccak256(seed)
    if (cached?.id === id) return cached
    const { pk } = await derive(seed)
    const account = { pk, ...identity(pk), id }
    cached = account
    return account
  }
  const counter = (pk: Hex) => profile + ".usage." + keccak256(pk)
  function used(pk: Hex) {
    const n = Number(localStorage.getItem(counter(pk)) ?? 0)
    if (!Number.isSafeInteger(n) || n < 0 || n > 340000) throw Error("Invalid local usage count.")
    return n
  }
  async function seed() {
    const record = await vault.keyStore.seed()
    if (!record || record.length !== 130 || slice(record, 0, 32) !== binding)
      throw Error("Unlock the correct Hegotá wallet first.")
    return slice(record, 32)
  }
  async function install(key: Hex, protection: Parameters<VaultApi["create"]>[0]) {
    await describe(key)
    return exclusive(async () => {
      if ((await vault.state()) !== "none") throw Error("Wallet already exists.")
      await vault.create(protection, concat([binding, key]))
    })
  }
  async function backup(password: string) {
    if (password.length < 10) throw Error("Use at least 10 characters.")
    const key = await seed(),
      { pk, address } = await describe(key)
    const salt = random(16),
      iv = random(12)
    const payload = concat([key, toHex(used(pk), { size: 4 }), address]) as Hex
    const data = toHex(
      new Uint8Array(
        await crypto.subtle.encrypt(
          { name: "AES-GCM", iv, additionalData: fromHex(binding) },
          await passwordKey(password, salt, 600000),
          fromHex(payload)
        )
      )
    )
    const a = document.createElement("a")
    a.href = URL.createObjectURL(
      new Blob([JSON.stringify({ profile, salt: toHex(salt), iv: toHex(iv), data })], { type: "application/json" })
    )
    a.download = profile + "-" + address.slice(2, 10) + ".json"
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 2000)
  }
  async function unpack(file: File, password: string) {
    if (file.size > 4096) throw Error("Invalid backup.")
    const f = JSON.parse(await file.text())
    if (
      f?.profile !== profile ||
      !/^0x[0-9a-f]{32}$/.test(f.salt) ||
      !/^0x[0-9a-f]{24}$/.test(f.iv) ||
      !/^0x[0-9a-f]{144}$/.test(f.data)
    )
      throw Error("Choose a Hegotá devnet-0 backup. Daisugi keys are separate.")
    const plain = toHex(
      new Uint8Array(
        await crypto.subtle
          .decrypt(
            { name: "AES-GCM", iv: fromHex(f.iv), additionalData: fromHex(binding) },
            await passwordKey(password, fromHex(f.salt), 600000),
            fromHex(f.data)
          )
          .catch(() => {
            throw Error("Incorrect password or changed backup.")
          })
      )
    )
    const key = slice(plain, 0, 32),
      account = await describe(key),
      count = Number(slice(plain, 32, 36))
    if (account.address.toLowerCase() !== slice(plain, 36) || count > 340000) throw Error("Backup identity mismatch.")
    await exclusive(async () => localStorage.setItem(counter(account.pk), String(Math.max(count, used(account.pk)))))
    return { key, account }
  }
  return {
    backup,
    unpack,
    install,
    current: async () => describe(await seed()),
    async sign(pk: Hex, tx: HegotaTx) {
      const key = await seed()
      if ((await describe(key)).pk !== pk) throw Error("Wallet changed.")
      const n = used(pk)
      if (n >= 340000) throw Error("Local signing limit reached.")
      localStorage.setItem(counter(pk), String(n + 1))
      const signed = await derive(key, tx)
      if (signed.pk !== pk || !signed.tx || (await seed()) !== key) throw Error("Signing key changed.")
      return signed.tx
    },
  }
}
