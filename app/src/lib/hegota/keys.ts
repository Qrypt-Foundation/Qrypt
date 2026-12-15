import type { SignerResult } from "./signer-core"
import {
  concat,
  keccak256,
  toHex,
  slice,
  size,
  isAddress,
  type Address,
  type Hex,
} from "viem"
import {
  fromHex,
  open,
  passwordKey,
  random,
  seal,
  type Sealed,
  type VaultApi,
} from "../vault/core"
import { hegota } from "../../../../packages/protocol/src/hegota-network"
import type { HegotaTx } from "../../../../packages/protocol/src/hegota"
import { identity } from "../../../../packages/protocol/src/hegota-account"
import { identityV2 } from "../../../../packages/protocol/src/hegota-account/v2"

/** Storage prefix, Web Lock and first backup format. Vaults since launch keep reading under it. */
export const profile = "qrypt-hegota-0-58942c65b3-5646-v1"
const profileV2 = "qrypt-hegota-0-58942c65b3-5646-v2"
const bind = (p: string) =>
  keccak256(toHex([p, hegota.chainId, hegota.genesis].join("/")))
/** v1 record: binding ‖ seed. The account is the key's v2 address, its v1 address is the legacy one. */
const binding = bind(profile)
/** v2 record: binding ‖ seed ‖ account. After a rotation the key no longer derives the address. */
const bindingV2 = bind(profileV2)
export const exclusive = <T>(fn: () => Promise<T>) =>
  navigator.locks.request(profile, fn)

const lower = (a: string) => a.toLowerCase() as Address
export type Key = {
  pk: Hex
  /** The v2 account this key signs for. */
  account: Address
  /** The key's v1 account, set only while the key is the account's initial key. */
  legacy?: { address: Address; runtime: Hex }
  id: Hex
}

type Signed = { pk: Hex; tx?: HegotaTx; signature?: Hex }
type Job = { tx?: HegotaTx; digest?: Hex }
/** Visible time a signer worker gets to answer. A key and a signature take a few seconds even on a phone. */
const STALL_MS = 30000

function inWorker(seed: Hex, job: Job) {
  return new Promise<SignerResult | "stalled">((resolve) => {
    let w: Worker
    try {
      w = new Worker(new URL("./signer.worker.ts", import.meta.url), {
        type: "module",
      })
    } catch {
      return resolve("stalled")
    }
    // Count only time the page is visible: a hidden page may pause its workers, and that is not a stall.
    let visible = 0
    let last = Date.now()
    const tick = setInterval(() => {
      const now = Date.now()
      if (typeof document === "undefined" || document.visibilityState === "visible")
        visible += now - last
      last = now
      if (visible >= STALL_MS) done("stalled")
    }, 1000)
    const done = (r: SignerResult | "stalled") => {
      clearInterval(tick)
      w.terminate()
      resolve(r)
    }
    w.onerror = () => done("stalled")
    w.onmessage = ({ data }) => done(data)
    w.postMessage({ seed, ...job })
  })
}

/**
 * Signs in a short-lived worker. If the worker fails to start or never answers (seen on a phone right after the Face ID
 * sheet), the same code runs on this thread, which already holds the seed.
 */
async function derive(seed: Hex, job: Job = {}): Promise<Signed> {
  let r = await inWorker(seed, job)
  if (r === "stalled") {
    console.warn("Hegotá signer worker did not answer; signing on the main thread.")
    r = (await import("./signer-core")).runSigner({ seed, ...job })
  }
  if ("error" in r) throw Error(r.error)
  return r
}

function parse(record: Hex | null) {
  if (record && size(record) === 64 && slice(record, 0, 32) === binding)
    return { seed: slice(record, 32) }
  if (record && size(record) === 84 && slice(record, 0, 32) === bindingV2)
    return { seed: slice(record, 32, 64), account: lower(slice(record, 64)) }
  throw Error("Unlock the correct Hegotá wallet first.")
}
const encode = (seed: Hex, account: Address) =>
  concat([bindingV2, seed, account])

export function keys(vault: VaultApi) {
  const cache = new Map<Hex, Hex>()
  async function describe(seed: Hex, account?: Address): Promise<Key> {
    const id = keccak256(seed)
    let pk = cache.get(id)
    if (!pk) {
      pk = (await derive(seed)).pk.toLowerCase() as Hex
      cache.set(id, pk)
    }
    const initial = identityV2(pk).address
    const own = lower(account ?? initial)
    const v1 = identity(pk)
    return {
      pk,
      account: own,
      legacy:
        own === initial
          ? { address: lower(v1.address), runtime: v1.runtime }
          : undefined,
      id,
    }
  }
  const counter = (pk: Hex) => profile + ".usage." + keccak256(pk)
  function used(pk: Hex) {
    const n = Number(localStorage.getItem(counter(pk)) ?? 0)
    if (!Number.isSafeInteger(n) || n < 0 || n > 340000)
      throw Error("Invalid local usage count.")
    return n
  }
  function count(pk: Hex) {
    const n = used(pk)
    if (n >= 340000) throw Error("Local signing limit reached.")
    localStorage.setItem(counter(pk), String(n + 1))
  }
  const bump = (pk: Hex, n: number) =>
    exclusive(async () =>
      localStorage.setItem(counter(pk), String(Math.max(n, used(pk))))
    )
  const record = async (pending = false) =>
    parse(
      await (pending ? vault.keyStore.pending.get() : vault.keyStore.seed())
    )
  async function read(pending = false) {
    const r = await record(pending)
    return { ...r, key: await describe(r.seed, r.account) }
  }
  /** Loads the signing seed and checks it still belongs to `key`. */
  async function seedOf(key: Key, pending = false) {
    const r = await read(pending)
    if (r.key.pk !== key.pk || r.key.account !== key.account)
      throw Error("Wallet changed. Refresh and review again.")
    return r.seed
  }

  async function install(
    seed: Hex,
    account: Address | undefined,
    protection: Parameters<VaultApi["create"]>[0]
  ) {
    const key = await describe(seed, account)
    await exclusive(async () => {
      if ((await vault.state()) !== "none")
        throw Error("Wallet already exists.")
      await vault.create(protection, encode(seed, key.account))
    })
    return key
  }

  async function backup(password: string, pending = false) {
    if (password.length < 10) throw Error("Use at least 10 characters.")
    const { seed, key } = await read(pending)
    const salt = random(16),
      iv = random(12)
    const payload = concat([
      seed,
      toHex(used(key.pk), { size: 4 }),
      key.account,
    ])
    const data = toHex(
      new Uint8Array(
        await crypto.subtle.encrypt(
          { name: "AES-GCM", iv, additionalData: fromHex(bindingV2) },
          await passwordKey(password, salt, 600000),
          fromHex(payload)
        )
      )
    )
    const a = document.createElement("a")
    a.href = URL.createObjectURL(
      new Blob(
        [
          JSON.stringify({
            profile: profileV2,
            salt: toHex(salt),
            iv: toHex(iv),
            data,
          }),
        ],
        {
          type: "application/json",
        }
      )
    )
    a.download =
      "qrypt-hegota-" +
      key.account.slice(2, 10) +
      "-" +
      keccak256(key.pk).slice(2, 8) +
      ".json"
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 2000)
  }

  /** Opens a v1 or v2 backup. The caller checks the key still controls the account onchain. */
  async function unpack(file: File, password: string) {
    if (file.size > 4096) throw Error("Invalid backup.")
    const f = JSON.parse(await file.text())
    const v2 = f?.profile === profileV2
    if (
      (!v2 && f?.profile !== profile) ||
      !/^0x[0-9a-f]{32}$/.test(f.salt) ||
      !/^0x[0-9a-f]{24}$/.test(f.iv) ||
      !/^0x[0-9a-f]{144}$/.test(f.data)
    )
      throw Error("Choose a Hegotá devnet-0 backup. Daisugi keys are separate.")
    const plain = toHex(
      new Uint8Array(
        await crypto.subtle
          .decrypt(
            {
              name: "AES-GCM",
              iv: fromHex(f.iv),
              additionalData: fromHex(v2 ? bindingV2 : binding),
            },
            await passwordKey(password, fromHex(f.salt), 600000),
            fromHex(f.data)
          )
          .catch(() => {
            throw Error("Incorrect password or changed backup.")
          })
      )
    )
    const seed = slice(plain, 0, 32),
      n = Number(slice(plain, 32, 36)),
      address = lower(slice(plain, 36))
    if (n > 340000 || !isAddress(address))
      throw Error("Backup identity mismatch.")
    const key = await describe(seed, v2 ? address : undefined)
    // v1 backups name the key's v1 address.
    if (!v2 && key.legacy?.address !== address)
      throw Error("Backup identity mismatch.")
    await bump(key.pk, n)
    return { seed, key }
  }

  async function wrapRecovery(kek: CryptoKey, key: Key) {
    const seed = await seedOf(key)
    return seal(
      kek,
      fromHex(
        concat([encode(seed, key.account), toHex(used(key.pk), { size: 4 })])
      )
    )
  }
  async function openRecovery(kek: CryptoKey, sealed: Sealed) {
    const payload = toHex(await open(kek, sealed))
    if (size(payload) !== 88)
      throw Error("Recovery belongs to another wallet version.")
    const { seed, account } = parse(slice(payload, 0, 84))
    const key = await describe(seed, account)
    await bump(key.pk, Number(slice(payload, 84)))
    return { seed, key }
  }

  return {
    describe,
    install,
    backup,
    unpack,
    wrapRecovery,
    openRecovery,
    fresh: () => toHex(random(32)),
    current: async () => (await read()).key,
    /** Lean-signs `tx` with the account key, and with the pending key when the transaction rotates to it. */
    async sign(key: Key, tx: HegotaTx, next?: Key) {
      const seed = await seedOf(key)
      const nextSeed = next && (await seedOf(next, true))
      count(key.pk)
      let signed = (await derive(seed, { tx })).tx
      if (next && nextSeed) {
        count(next.pk)
        signed = signed && (await derive(nextSeed, { tx: signed })).tx
      }
      if (!signed || (await seedOf(key)) !== seed)
        throw Error("Signing key changed.")
      return signed
    },
    /** A bare leanSPHINCS signature of `digest`, for Qrypt's own APIs and app signatures. */
    async signDigest(key: Key, digest: Hex) {
      const seed = await seedOf(key)
      count(key.pk)
      const { pk, signature } = await derive(seed, { digest })
      if (pk.toLowerCase() !== key.pk || !signature)
        throw Error("Signing key changed.")
      return signature
    },
    /** The next key, sealed in the vault's pending slot until the rotation lands. */
    replacement(key: Key) {
      return exclusive(async () => {
        if ((await read()).key.pk !== key.pk)
          throw Error("Refresh this account.")
        if (!(await vault.keyStore.pending.get()))
          await vault.keyStore.pending.set(
            encode(toHex(random(32)), key.account)
          )
        const next = (await read(true)).key
        if (next.account !== key.account || next.pk === key.pk)
          throw Error("Invalid replacement key.")
        return next
      })
    },
    /** Follows the onchain key: promotes the pending key once a rotation to it has landed. */
    async reconcile(key: Key, keyHash: Hex) {
      if (keyHash === keccak256(key.pk)) return key
      return exclusive(async () => {
        const saved = (await read()).key
        if (saved.account !== key.account) throw Error("Wallet changed.")
        if (keyHash === keccak256(saved.pk)) return saved
        if (await vault.keyStore.pending.get()) {
          const next = (await read(true)).key
          if (next.account === key.account && keyHash === keccak256(next.pk)) {
            await vault.promotePending()
            return next
          }
        }
        throw Error(
          "This key no longer controls the account. Restore your newest backup."
        )
      })
    },
  }
}
export type Keys = ReturnType<typeof keys>
