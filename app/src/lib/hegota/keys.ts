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
  type Unlock,
  type VaultApi,
} from "../vault/core"
import { keep } from "../storage"
import { AccountMoved } from "../wallet/driver"
import { hegota } from "../../../../packages/protocol/src/hegota-network"
import type { HegotaTx } from "../../../../packages/protocol/src/hegota"
import { identityV3 } from "../../../../packages/protocol/src/hegota-account"
import { STANDARD_SIGNING_LIMIT } from "../../../../packages/lean/hegota/protocol"
import { entropyToPhrase, phraseDeriver } from "./phrase"
import { profile } from "./profile"

export { profile }
/** Phrase record: binding ‖ entropy ‖ account' ‖ index ‖ securing ‖ address ‖ public key. The binding pins the chain and genesis. */
const bindingV3 = keccak256(
  toHex([profile, hegota.chainId, hegota.genesis].join("/"))
)
export const exclusive = <T>(fn: () => Promise<T>) =>
  navigator.locks.request(profile, fn)

/** Signatures one key may make, from the signer's standard profile. */
export const SIGNING_LIMIT: number = STANDARD_SIGNING_LIMIT
/**
 * Signing requests of that limit only a rotation may use, so a key that has reached it can still hand over to the next one
 * after several failed tries: the limit counts requests, whether or not a signature came out or a transaction landed.
 */
const ROTATION_RESERVE = 32
/** Left before the reserve when the wallet starts asking for a rotation. */
const ROTATE_SOON = 1000
/**
 * Key indexes an account can use, 0 to KEY_LIMIT - 1. A restore looks through all of them and no rotation goes past them.
 * "Rotate key" stops RESTORE_RESERVE short, because each restore needs one more rotation.
 */
export const KEY_LIMIT = 256
const RESTORE_RESERVE = 32
/** Keys derived at once: a phone has few fast cores, and a restore that knows where to look needs only a handful. */
const PARALLEL = Math.min(4, Math.max(2, (navigator.hardwareConcurrency || 4) - 2))

/** Runs `fn` over `items` in order, `PARALLEL` at a time, until all are done or one returns true. */
async function pool<T>(items: T[], fn: (item: T) => Promise<boolean | void>) {
  let next = 0
  let stop = false
  await Promise.all(
    Array.from({ length: Math.min(PARALLEL, items.length) }, async () => {
      while (!stop && next < items.length) if (await fn(items[next++])) stop = true
    })
  )
}

const lower = (a: string) => a.toLowerCase() as Address
export type Key = {
  /** The raw 40-byte leanSPHINCS public key, as the account's `signer()` reports it. */
  pk: Hex
  /** The v3 account this key signs for. */
  account: Address
  /** The key's index in its account: the last level of m/44'/1272979177'/account'/0'/index'. */
  index: number
  /** The account level of the path, `account'`. */
  path: number
  id: Hex
}

type Signed = { pk: Hex; tx?: HegotaTx; signature?: Hex }
type Job = { tx?: HegotaTx; digest?: Hex }
/** Visible time a signer worker gets to answer. A key and a signature take a few seconds even on a phone. */
const STALL_MS = 30000

function inWorker(seed: Hex, job: Job, signal?: AbortSignal) {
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
    const cancel = () => done({ error: "Cancelled." })
    const done = (r: SignerResult | "stalled") => {
      clearInterval(tick)
      signal?.removeEventListener("abort", cancel)
      w.terminate()
      resolve(r)
    }
    signal?.addEventListener("abort", cancel)
    w.onerror = () => done("stalled")
    w.onmessage = ({ data }) => done(data)
    w.postMessage({ seed, ...job })
  })
}

/**
 * Signs in a short-lived worker. If the worker fails to start or never answers (seen on a phone right after the Face ID
 * sheet), the same code runs on this thread, which already holds the seed. `request` runs before each of the two, since the
 * worker may have signed before it went quiet.
 */
async function derive(
  seed: Hex,
  job: Job = {},
  { signal, request }: { signal?: AbortSignal; request?: () => void } = {}
): Promise<Signed> {
  signal?.throwIfAborted()
  request?.()
  let r = await inWorker(seed, job, signal)
  if (r === "stalled") {
    request?.()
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
  /** The public key at `index`. Sealed with the rest, so opening the wallet derives nothing. */
  pk: Hex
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
    w.pk,
  ])

function parse(record: Hex | null): Wallet {
  if (record && size(record) === 133 && slice(record, 0, 32) === bindingV3) {
    const securing = slice(record, 72, 73)
    if (securing !== "0x00" && securing !== "0x01")
      throw Error("Unlock the correct Hegotá wallet first.")
    return {
      entropy: slice(record, 32, 64),
      path: Number(slice(record, 64, 68)),
      index: Number(slice(record, 68, 72)),
      securing: securing === "0x01",
      address: lower(slice(record, 73, 93)),
      pk: slice(record, 93),
    }
  }
  // Test builds until 23 December did not store the public key.
  if (record && size(record) === 93 && slice(record, 0, 32) === bindingV3)
    throw Error("An earlier test build of Qrypt made this wallet. Restore it with your 24-word recovery phrase.")
  throw Error("Unlock the correct Hegotá wallet first.")
}

/** Names a phrase on this device without revealing it, so sibling accounts can find each other. */
export const phraseId = (entropy: Hex) =>
  slice(keccak256(concat([bindingV3, entropy])), 0, 8)

export function keys(vault: VaultApi) {
  const cache = new Map<Hex, Hex>()
  async function publicKey(seed: Hex, signal?: AbortSignal) {
    const id = keccak256(seed)
    let pk = cache.get(id)
    if (!pk) {
      pk = (await derive(seed, {}, { signal })).pk.toLowerCase() as Hex
      cache.set(id, pk)
    }
    return pk
  }
  async function describe(
    seed: Hex,
    account: Address | undefined,
    path: number,
    index: number
  ): Promise<Key> {
    const pk = await publicKey(seed)
    return {
      pk,
      account: lower(account ?? identityV3(pk).address),
      index,
      path,
      id: keccak256(seed),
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
  /** Counts one signing request before it is made. Only a rotation may dip into the reserve. */
  function count(pk: Hex, rotating = false) {
    const n = used(pk)
    if (n >= SIGNING_LIMIT)
      throw Error("This key has made every signature it safely can on this device.")
    if (!rotating && n >= SIGNING_LIMIT - ROTATION_RESERVE)
      throw Error("This key has reached its signing limit. Rotate your key to keep using this account.")
    keep(localStorage, counter(pk), String(n + 1))
  }

  async function read() {
    const wallet = parse(await vault.keyStore.seed())
    const seed = await seedOf(wallet.entropy, wallet.path, wallet.index)
    // Trusted as far as the vault is, and checked against the seed before any signature leaves.
    cache.set(keccak256(seed), wallet.pk)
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

  /** The wallet record for an account of a phrase at its first key, which gives the address. */
  async function wallet(entropy: Hex, path: number): Promise<Wallet> {
    const [{ pk, account: address }] = await keysAt(entropy, path, [0])
    return { entropy, path, index: 0, securing: false, address, pk }
  }

  /** Writes a wallet's record into a slot. `replace` allows a slot that holds the same account already. */
  const write = (target: VaultApi, replace: boolean, seal: () => Promise<void>) =>
    exclusive(async () => {
      if (!replace && (await target.state()) !== "none")
        throw Error("Another tab just added an account here. Review again.")
      await seal()
    })

  return {
    wallet,
    keysAt,
    /** Puts a wallet into a slot under a new password or passkey, and leaves that slot unlocked. */
    install: (target: VaultApi, w: Wallet, protection: Parameters<VaultApi["create"]>[0], replace = false) =>
      write(target, replace, () => target.create(protection, encodeWallet(w))),
    share: () => vault.share(),
    /** Puts a wallet into another slot, opened by the same password or passkey, and leaves it locked. */
    adopt: (target: VaultApi, shared: SharedProtection, w: Wallet, replace = false) =>
      write(target, replace, () => target.createShared(shared, encodeWallet(w))),
    /**
     * The index of the key the account holds on-chain (`signer()`'s raw key), or null past KEY_LIMIT. `rotations` is how
     * often the chain says the account has rotated, at least, which is where the key is unless something else rotated it.
     * After that, each rotation is a transaction, so the account's `nonce` bounds the index.
     */
    async locate(entropy: Hex, path: number, onchain: Hex, nonce: bigint, rotations = 0) {
      const d = await phraseDeriver(fromHex(entropy))
      const found = new AbortController()
      let index: number | null = null
      const look = (from: number, to: number) =>
        pool(Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i), async (i) => {
          try {
            if ((await publicKey(d.at(path, i), found.signal)) !== onchain) return
          } catch (e) {
            if (found.signal.aborted) return
            throw e
          }
          index = i
          found.abort()
          return true
        })
      const likely = nonce < BigInt(KEY_LIMIT) ? Number(nonce) : KEY_LIMIT
      try {
        const from = Math.min(rotations, KEY_LIMIT)
        for (const [a, b] of [[from, from + 1], [0, 1], [from + 1, likely], [1, from], [Math.max(from + 1, likely), KEY_LIMIT]])
          if (index === null) await look(a, Math.min(b, KEY_LIMIT))
        return index
      } finally {
        found.abort()
        d.wipe()
      }
    },
    /** Account `account'` `from` to `to - 1` of a phrase, each with the address its index 0 key gives. */
    async wallets(entropy: Hex, from: number, to: number) {
      const out: Wallet[] = []
      await pool(Array.from({ length: to - from }, (_, i) => i), async (i) => {
        out[i] = await wallet(entropy, from + i)
      })
      return out
    },
    async current() {
      const r = await read()
      return { key: r.key, wallet: r.wallet }
    },
    /** The 24 words, for an owner who just gave the password or passkey again. */
    async phrase(unlock: Unlock) {
      return entropyToPhrase(fromHex(parse(await vault.reveal(unlock)).entropy))
    },
    /** Points the open wallet's record at the key a scan found. */
    async save(w: Wallet) {
      await exclusive(async () => {
        if ((await read()).wallet.address !== w.address) throw Error("Wallet changed.")
        await vault.keyStore.save(encodeWallet(w))
      })
    },
    /** True when the key is close enough to its signing limit that the user should rotate it. */
    rotateSoon: (key: Key) => used(key.pk) >= SIGNING_LIMIT - ROTATION_RESERVE - ROTATE_SOON,
    entropy: async () => (await read()).wallet.entropy,
    /** The passkey-sealed phrase for Qrypt's recovery store: this wallet's, or `entropy`'s. */
    async wrapRecovery(kek: CryptoKey, entropy?: Hex) {
      return seal(kek, fromHex(entropy ?? (await read()).wallet.entropy))
    },
    /**
     * A signature by the key at (`path`, `index`) of a phrase this device holds, for Qrypt's own APIs on behalf of an
     * account other than the open one (a replaced phrase's recovery, or a co-signing member). It counts against that
     * key's limit like any other.
     */
    async signAs(entropy: Hex, path: number, index: number, digest: Hex) {
      const seed = await seedOf(entropy, path, index)
      const pk = await publicKey(seed)
      const { signature } = await derive(seed, { digest }, { request: () => count(pk) })
      if (!signature) throw Error("Signing key changed.")
      return { pk, signature }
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
      const own = await derive(r.seed, { tx }, { request: () => count(key.pk, !!next) })
      if (own.pk.toLowerCase() !== key.pk) throw Error("Signing key changed.")
      let signed = own.tx
      if (next && nextKey) {
        const nextSeed = await seedOf(
          r.wallet.entropy,
          r.wallet.path,
          next.index
        )
        signed = signed && (await derive(nextSeed, { tx: signed }, { request: () => count(next.pk, true) })).tx
      }
      if (!signed || (await check(key)).seed !== r.seed)
        throw Error("Signing key changed.")
      return signed
    },
    /** A bare leanSPHINCS signature of `digest`, for Qrypt's own APIs and app signatures. */
    async signDigest(key: Key, digest: Hex) {
      const r = await check(key)
      const { pk, signature } = await derive(r.seed, { digest }, { request: () => count(key.pk) })
      if (pk.toLowerCase() !== key.pk || !signature)
        throw Error("Signing key changed.")
      return signature
    },
    /** The key a rotation moves to: the next index of the same account, as long as a restore can still find it. */
    async next(key: Key) {
      const r = await check(key)
      const last = KEY_LIMIT - 1 - (r.wallet.securing ? 0 : RESTORE_RESERVE)
      if (r.wallet.index >= last)
        throw Error("This account has used the keys Qrypt can restore from its recovery phrase. Use Replace recovery phrase to move to a new one.")
      return nextOf(r)
    },
    /**
     * Follows the onchain key, `signer()`'s raw 40-byte key. The record moves to the next index only once a receipt shows
     * that this device's own rotation put it there (`made`). A move this device did not make, even to the next index, means
     * another device holds that key and has signed with it, so this one must restore and move past it (#117).
     */
    async reconcile(key: Key, onchain: Hex, made: (pk: Hex) => "yes" | "no" | "unknown") {
      if (onchain === key.pk)
        return { key, securing: (await read()).wallet.securing }
      return exclusive(async () => {
        const r = await read()
        if (r.wallet.address !== key.account) throw Error("Wallet changed.")
        if (onchain === r.key.pk)
          return { key: r.key, securing: r.wallet.securing }
        const next = await nextOf(r)
        const own = onchain === next.pk ? made(next.pk) : "no"
        if (own === "unknown")
          throw Error("Checking which device moved this account to its new key. This can take two minutes.")
        if (own === "yes") {
          await vault.keyStore.save(
            encodeWallet({ ...r.wallet, index: next.index, pk: next.pk, securing: false })
          )
          return { key: next, securing: false }
        }
        throw new AccountMoved(
          "Another device moved this account to a new key. Restore it here to keep using it on this device. The other device then has to restore it before it can pay again."
        )
      })
    },
  }
}
export type Keys = ReturnType<typeof keys>
