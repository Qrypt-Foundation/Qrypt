import type { SignerResult } from "./signer-core"
import {
  concat,
  keccak256,
  toHex,
  slice,
  size,
  type Address,
  type Hex,
} from "viem"
import {
  fromHex,
  open,
  seal,
  type Sealed,
  type SharedProtection,
  type VaultApi,
} from "../vault/core"
import { hegota } from "../../../../packages/protocol/src/hegota-network"
import type { HegotaTx } from "../../../../packages/protocol/src/hegota"
import { identity } from "../../../../packages/protocol/src/hegota-account"
import { identityV2 } from "../../../../packages/protocol/src/hegota-account/v2"
import { PROFILES } from "../../../../packages/lean/hegota/scheme"
import { entropyToPhrase, phraseDeriver } from "./phrase"

/** Storage prefix and Web Lock. Unchanged from launch; the record format below has its own binding. */
export const profile = "qrypt-hegota-0-58942c65b3-5646-v1"
const profileV2 = "qrypt-hegota-0-58942c65b3-5646-v2"
const profileV3 = "qrypt-hegota-0-58942c65b3-5646-v3"
const bind = (p: string) =>
  keccak256(toHex([p, hegota.chainId, hegota.genesis].join("/")))
/** Earlier records held a random seed. They have no recovery phrase and cannot be opened by this build. */
const retiredBindings = [bind(profile), bind(profileV2)]
/** Phrase record: binding ‖ entropy ‖ account' ‖ index ‖ securing ‖ address. */
const bindingV3 = bind(profileV3)
export const exclusive = <T>(fn: () => Promise<T>) =>
  navigator.locks.request(profile, fn)

/**
 * Signatures one key may make. Read from the signer's profile, so the 160-bit scheme's smaller limit (130,687) follows when
 * the signer changes.
 */
export const SIGNING_LIMIT: number = PROFILES.standard.limit
/** Key indexes tried when a restore looks for the account's current key. */
export const SCAN_LIMIT = 50

const lower = (a: string) => a.toLowerCase() as Address
export type Key = {
  pk: Hex
  /** The v2 account this key signs for. */
  account: Address
  /** The key's index in its account: the last level of m/44'/1272979177'/account'/0'/index'. */
  index: number
  /** The account level of the path, `account'`. */
  path: number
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


/** What the vault keeps: the phrase's entropy, which account of it, which key of that account, and the account's address. */
export type Wallet = {
  /** 32 bytes: the 24-word phrase. */
  entropy: Hex
  /** `account'` of the path. */
  path: number
  /** The index of the key the account holds on-chain, or will hold once `securing` is done. */
  index: number
  /** Set after a restore: the account's key has signed on an unknown number of devices, so it moves to the next index first. */
  securing: boolean
  /** The account's address, from its index 0 key. A rotation never changes it. */
  address: Address
}

const u32 = (n: number) => toHex(n, { size: 4 })
export const encodeWallet = (w: Wallet) =>
  concat([
    bindingV3,
    w.entropy,
    u32(w.path),
    u32(w.index),
    w.securing ? "0x01" : "0x00",
    w.address,
  ])

function parse(record: Hex | null): Wallet {
  if (record && size(record) === 93 && slice(record, 0, 32) === bindingV3) {
    const securing = slice(record, 72, 73)
    if (securing !== "0x00" && securing !== "0x01")
      throw Error("Unlock the correct Hegotá wallet first.")
    return {
      entropy: slice(record, 32, 64),
      path: Number(slice(record, 64, 68)),
      index: Number(slice(record, 68, 72)),
      securing: securing === "0x01",
      address: lower(slice(record, 73)),
    }
  }
  if (
    record &&
    [64, 84].includes(size(record)) &&
    retiredBindings.includes(slice(record, 0, 32))
  )
    throw Error(
      "This wallet was made before recovery phrases and cannot be opened here."
    )
  throw Error("Unlock the correct Hegotá wallet first.")
}

/** Names a phrase on this device without revealing it, so sibling accounts can find each other. */
export const phraseId = (entropy: Hex) =>
  slice(keccak256(concat([bindingV3, entropy])), 0, 8)

export function keys(vault: VaultApi) {
  const cache = new Map<Hex, Hex>()
  async function describe(
    seed: Hex,
    account: Address | undefined,
    path: number,
    index: number
  ): Promise<Key> {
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
      index,
      path,
      legacy:
        own === initial
          ? { address: lower(v1.address), runtime: v1.runtime }
          : undefined,
      id,
    }
  }
  /** The keys of one account at the given indexes, from one phrase. `account` is the address, once known. */
  async function keysAt(
    entropy: Hex,
    path: number,
    indexes: number[],
    account?: Address
  ) {
    const d = await phraseDeriver(fromHex(entropy))
    try {
      const seeds = indexes.map((i) => d.at(path, i))
      return Promise.all(
        seeds.map((seed, n) => describe(seed, account, path, indexes[n]))
      )
    } finally {
      d.wipe()
    }
  }
  async function seedOf(entropy: Hex, path: number, index: number) {
    const d = await phraseDeriver(fromHex(entropy))
    try {
      return d.at(path, index)
    } finally {
      d.wipe()
    }
  }

  const counter = (pk: Hex) => profile + ".usage." + keccak256(pk)
  function used(pk: Hex) {
    const n = Number(localStorage.getItem(counter(pk)) ?? 0)
    if (!Number.isSafeInteger(n) || n < 0 || n > SIGNING_LIMIT)
      throw Error("Invalid local usage count.")
    return n
  }
  function count(pk: Hex) {
    const n = used(pk)
    if (n >= SIGNING_LIMIT)
      throw Error("Local signing limit reached. Rotate your key.")
    localStorage.setItem(counter(pk), String(n + 1))
  }

  async function read() {
    const wallet = parse(await vault.keyStore.seed())
    const seed = await seedOf(wallet.entropy, wallet.path, wallet.index)
    const key = await describe(seed, wallet.address, wallet.path, wallet.index)
    return { wallet, seed, key }
  }
  /** The key at the wallet's current index, and the key a rotation would move to. */
  async function check(key: Key) {
    const r = await read()
    if (r.key.pk !== key.pk || r.key.account !== key.account)
      throw Error("Wallet changed. Refresh and review again.")
    return r
  }
  async function nextOf(r: Awaited<ReturnType<typeof read>>) {
    const [next] = await keysAt(
      r.wallet.entropy,
      r.wallet.path,
      [r.wallet.index + 1],
      r.wallet.address
    )
    return next
  }

  /** The wallet record for an account of a phrase, with the address its index 0 key gives. */
  async function wallet(
    entropy: Hex,
    path: number,
    index = 0,
    securing = false
  ): Promise<Wallet> {
    const [first] = await keysAt(entropy, path, [0])
    return {
      entropy,
      path,
      index,
      securing,
      address: lower(identityV2(first.pk).address),
    }
  }

  async function install(
    w: Wallet,
    protection: Parameters<VaultApi["create"]>[0]
  ) {
    const key = (await keysAt(w.entropy, w.path, [w.index], w.address))[0]
    await exclusive(async () => {
      if ((await vault.state()) !== "none")
        throw Error("Wallet already exists.")
      await vault.create(protection, encodeWallet(w))
    })
    return key
  }

  return {
    describe,
    wallet,
    install,
    keysAt,
    async share() {
      return vault.share()
    },
    /** Another vault of this device, opened by the same password or passkey. */
    async adopt(
      target: VaultApi,
      shared: SharedProtection,
      w: Wallet
    ) {
      await target.createShared(shared, encodeWallet(w))
    },
    /** The index of the key whose hash the account holds on-chain, scanning from 0. */
    async locate(entropy: Hex, path: number, keyHash: Hex) {
      for (let i = 0; i <= SCAN_LIMIT; i++) {
        const [key] = await keysAt(entropy, path, [i])
        if (keccak256(key.pk) === keyHash) return i
      }
      return null
    },
    async current() {
      const r = await read()
      return { key: r.key, wallet: r.wallet }
    },
    /** The 24 words, for the owner to read. Needs the unlocked vault. */
    async phrase() {
      return entropyToPhrase(fromHex((await read()).wallet.entropy))
    },
    entropy: async () => (await read()).wallet.entropy,
    /** The passkey-sealed phrase for Qrypt's recovery store. */
    async wrapRecovery(kek: CryptoKey) {
      return seal(kek, fromHex((await read()).wallet.entropy))
    },
    async openRecovery(kek: CryptoKey, sealed: Sealed) {
      const entropy = toHex(await open(kek, sealed))
      if (size(entropy) !== 32)
        throw Error("Recovery belongs to another wallet version.")
      return entropy
    },
    /** Lean-signs `tx` with the account key, and with the next index's key when the transaction rotates to it. */
    async sign(key: Key, tx: HegotaTx, next?: Key) {
      const r = await check(key)
      const nextKey = next && (await nextOf(r))
      if (next && nextKey?.pk !== next.pk)
        throw Error("Wallet changed. Refresh and review again.")
      count(key.pk)
      let signed = (await derive(r.seed, { tx })).tx
      if (next && nextKey) {
        count(next.pk)
        const nextSeed = await seedOf(
          r.wallet.entropy,
          r.wallet.path,
          next.index
        )
        signed = signed && (await derive(nextSeed, { tx: signed })).tx
      }
      if (!signed || (await check(key)).seed !== r.seed)
        throw Error("Signing key changed.")
      return signed
    },
    /** A bare leanSPHINCS signature of `digest`, for Qrypt's own APIs and app signatures. */
    async signDigest(key: Key, digest: Hex) {
      const r = await check(key)
      count(key.pk)
      const { pk, signature } = await derive(r.seed, { digest })
      if (pk.toLowerCase() !== key.pk || !signature)
        throw Error("Signing key changed.")
      return signature
    },
    /** The key a rotation moves to: the next index of the same account. */
    async next(key: Key) {
      return nextOf(await check(key))
    },
    /**
     * Follows the onchain key. Once a rotation to the next index has landed, the record moves to it and stops asking for one.
     * Anything further ahead means another device rotated, and this one must restore from the phrase.
     */
    async reconcile(key: Key, keyHash: Hex) {
      if (keyHash === keccak256(key.pk))
        return { key, securing: (await read()).wallet.securing }
      return exclusive(async () => {
        const r = await read()
        if (r.wallet.address !== key.account) throw Error("Wallet changed.")
        if (keyHash === keccak256(r.key.pk))
          return { key: r.key, securing: r.wallet.securing }
        const next = await nextOf(r)
        if (keyHash === keccak256(next.pk)) {
          await vault.keyStore.save(
            encodeWallet({ ...r.wallet, index: next.index, securing: false })
          )
          return { key: next, securing: false }
        }
        throw Error(
          "This device is behind your account's current key. Restore your recovery phrase."
        )
      })
    },
  }
}
export type Keys = ReturnType<typeof keys>
