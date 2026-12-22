import {
  encodeFunctionData,
  formatEther,
  getAddress,
  isAddressEqual,
  isHex,
  parseAbi,
  recoverAddress,
  sha256,
  size,
  slice,
  toHex,
  type Address,
  type Hex,
} from "viem"
import {
  SPONSOR_MAX_FEE_WEI,
  STORAGE_SET_GAS,
  TIP_WEI,
  approveHashCall,
  buildSweepV3,
  buildV3,
  erc20TransferCall,
  identityV3,
  paymentCall,
  rotationCallsV3,
  type BuiltV3,
  type CallV3,
  type PaymentV3,
  type SweepAssets,
} from "../../../../packages/protocol/src/hegota-account"
import { authMessage40 } from "../../../../packages/protocol/src/hegota-account/server"
import { hegota } from "../../../../packages/protocol/src/hegota-network"
import {
  encodeHegota,
  fillSecpProof,
  fullHash,
  sigHash,
  txHash,
  type HegotaTx,
} from "../../../../packages/protocol/src/hegota"
import {
  AccountMoved,
  type WalletDriver,
  type Activity,
  type FeePayer,
  type Replacement,
  type Review,
  type View,
} from "../wallet/driver"
import type { Currency } from "../wallet/intents"
import { random, type PasskeyKey, type VaultApi } from "../vault/core"
import { askPasskey, createPasskey } from "../passkey"
import { recoveryMessage, type RecoveryRecord } from "../recovery-format"
import { API_BASE } from "../site"
import { findRoute, quote as poolQuote, swapCalls } from "../swap"
import { minOut, NATIVE } from "../uniswap-v4"
import { keys, exclusive, phraseId, profile, KEY_LIMIT, type Key, type Wallet } from "./keys"
import { phraseToEntropy } from "./phrase"
import { prefix, readMeta, removeSlot, writeMeta } from "./slots"
import { forgetSites } from "../connect/sites"
import { read, RpcRejection } from "./rpc"
import { amount, sponsorTerms, token, uniswap, usdc } from "./assets"
import {
  chooseSponsorship,
  parseTerms,
  refusesSponsorFrame,
  topUpFor,
  type SponsorTerms,
  type Sponsorship,
} from "./payment"
import {
  accountState,
  block,
  client,
  frameSucceeded,
  head,
  isAccountCode,
  isApproved,
  otherHoldings,
  receipt,
  recentTransfers,
  signerOf,
  type AccountState,
} from "./chain"

/**
 * A few wei per gas that make this page's transactions its own. Two devices that restore at once would otherwise sign the
 * same bytes, and both would take the one receipt for theirs.
 */
const OWN_WEI = BigInt(toHex(random(4))) % 1_048_576n
/** The sponsor co-signs nothing above its per-transaction cap, and the wallet holds every send to it. */
const FEE_CAP = SPONSOR_MAX_FEE_WEI
const mintCall = (asset: Address, to: Address, value: bigint): CallV3 => ({
  to: asset,
  value: 0n,
  data: encodeFunctionData({
    abi: parseAbi(["function mint(address,uint256)"]),
    functionName: "mint",
    args: [to, value],
  }),
  execution: 80_000n,
  state: 2n * STORAGE_SET_GAS,
})
const recoveryId = (credentialId: string) =>
  sha256(toHex(profile + "/" + credentialId))
const display = (address: Address, pk: Hex) => ({
  address: getAddress(address),
  keyId: pk,
})
const message = (e: unknown, fallback: string) =>
  e instanceof Error && e.message ? e.message : fallback

type Attempt = Activity & {
  frames: number
  payer?: Address
  /** The transaction's nonce and when it was sent, to tell a dropped transaction from a slow one. */
  nonce?: string
  at?: number
  /** The other name a node may give it: the full hash when `hash` is the signing hash, or the reverse. */
  alt?: Hex
  /** A rotation's new key, so the wallet adopts only rotations this device made. */
  next?: Hex
}
/** An attempt that never changed the account and never will. */
const over = (a: Attempt) => ["rejected", "dropped", "failed"].includes(a.status)
/** How long a transaction with no receipt by either hash stays pending while the account's nonce stands still. */
const PENDING_MS = 10 * 60 * 1000
const journal = (address: Address) =>
  profile + ".activity." + getAddress(address)
function history(address: Address): Attempt[] {
  const entries = JSON.parse(localStorage.getItem(journal(address)) ?? "[]")
  return Array.isArray(entries) ? entries : []
}
function save(address: Address, entry: Attempt, replaces?: Hex) {
  const rest = history(address).filter(
    (x) => x.hash !== entry.hash && x.hash !== replaces
  )
  localStorage.setItem(
    journal(address),
    JSON.stringify([entry, ...rest].slice(0, 50))
  )
}
function forget(address: Address, hash: Hex) {
  localStorage.setItem(
    journal(address),
    JSON.stringify(history(address).filter((x) => x.hash !== hash))
  )
}

/**
 * Settles the newest pending attempt from its receipt, looked up by both names a node may give it: every frame must
 * succeed, paid by the expected payer. Without a receipt it is dropped once the account's nonce (`nonce`, at block `at`)
 * has passed it or the wait has run out, so a transaction that never propagates does not block the account for good.
 */
async function settle(
  address: Address,
  at: number,
  nonce?: bigint
): Promise<Attempt | null> {
  const attempt = history(address)[0] ?? null
  if (attempt?.status !== "pending") return attempt
  let r = await receipt(attempt.hash)
  if (!r && attempt.alt) {
    r = await receipt(attempt.alt)
    if (r) {
      const named = r.transactionHash.toLowerCase() as Hex
      save(address, { ...attempt, hash: named, alt: attempt.hash }, attempt.hash)
      attempt.alt = attempt.hash
      attempt.hash = named
    }
  }
  if (!r) {
    const passed =
      nonce !== undefined &&
      attempt.nonce !== undefined &&
      nonce > BigInt(attempt.nonce)
    // A receipt can trail the nonce on a lagging upstream, so a passed nonce counts only after a short wait.
    const waited = Date.now() - (attempt.at ?? 0)
    if ((passed && waited > 120_000) || waited > PENDING_MS) {
      attempt.status = "dropped"
      save(address, attempt)
    }
    return attempt
  }
  if (Number(r.blockNumber) > at) return attempt
  if (
    r.transactionHash.toLowerCase() !== attempt.hash.toLowerCase() ||
    (await block(r.blockNumber)).hash !== r.blockHash
  )
    throw Error("Receipt mismatch. Refresh before retrying.")
  if (
    r.payer &&
    attempt.payer &&
    r.payer.toLowerCase() !== attempt.payer.toLowerCase()
  )
    throw Error("Unexpected fee payer in the receipt.")
  // A frame receipt has no transaction-level status (EIP-8141), and the devnet's upstreams disagree on the one the RPC
  // adds, so the outcome is the frames' outcome.
  const frames = r.frameReceipts
  attempt.status =
    frames?.length !== attempt.frames
      ? "unconfirmed"
      : frames.every(frameSucceeded)
        ? "included"
        : "failed"
  attempt.block = Number(r.blockNumber)
  if (!attempt.fee && r.effectiveGasPrice)
    attempt.fee =
      formatEther(BigInt(r.gasUsed) * BigInt(r.effectiveGasPrice)) + " ETH"
  save(address, attempt)
  return attempt
}

/** Waits for a submitted transaction to settle. */
async function settled(address: Address, hash: Hex) {
  const end = Date.now() + 180_000
  while (Date.now() < end) {
    const tip = await block("latest")
    const nonce = BigInt(await read<Hex>("eth_getTransactionCount", address, tip.number))
    const latest = await settle(address, Number(tip.number), nonce)
    if ((latest?.hash === hash || latest?.alt === hash) && latest.status !== "pending")
      return latest
    await new Promise((r) => setTimeout(r, 3000))
  }
  throw Error(
    "Still waiting for inclusion. Check Activity before trying again."
  )
}

/** The RPC refused the transaction. Final: nothing was admitted. `reason` is the node's own words. */
class Refused extends Error {
  reason: string
  constructor(reason: string) {
    super("The network rejected this transaction. Refresh and review it again.")
    this.reason = reason
  }
}

/**
 * Submits after the caller's checks. The attempt is kept under the hash the codec predicts (EIPs #12974: the signing
 * hash), then under the hash the RPC returns, which is what receipts are looked up by. Anything but a refusal may still
 * land, so the attempt stays pending.
 */
async function submit(
  address: Address,
  signed: HegotaTx,
  entry: Omit<Attempt, "hash" | "status">
) {
  const expected = txHash(signed)
  const other = expected === sigHash(signed) ? fullHash(signed) : sigHash(signed)
  const attempt: Attempt = {
    ...entry,
    hash: expected,
    alt: other,
    nonce: String(signed.nonce),
    at: Date.now(),
    status: "pending",
  }
  save(address, attempt)
  let result: unknown
  try {
    result = await read<Hex>("eth_sendRawTransaction", encodeHegota(signed))
  } catch (e) {
    if (e instanceof RpcRejection) {
      save(address, { ...attempt, status: "rejected" })
      throw new Refused(e.message)
    }
    throw Error("Submission uncertain. Check Activity before trying again.", {
      cause: e,
    })
  }
  if (!isHex(result) || size(result) !== 32)
    throw Error("Submission uncertain. Check Activity before trying again.")
  const hash = result.toLowerCase() as Hex
  if (hash !== expected) {
    if (hash !== other)
      console.warn("Hegotá RPC named the transaction " + hash + ", neither of its hashes.")
    save(address, { ...attempt, hash, alt: expected }, expected)
  }
  return hash
}

const json = async (res: Response) =>
  (await res.json().catch(() => ({}))) as Record<string, unknown>
const text = (v: unknown) => (typeof v === "string" && v ? v : undefined)

/**
 * The sponsor co-signs only after its own checks; its signature must recover to the sponsor in the deployment. A limit
 * (`code` set) comes back as the service's own sentence.
 */
async function cosign(signed: HegotaTx) {
  const res = await fetch(API_BASE + "/api/sponsor", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ tx: encodeHegota(signed) }),
  }).catch(() => null)
  const body = res ? await json(res) : {}
  const error = text(body.error)
  if (error && text(body.code)) throw Error(error)
  const sig = body.signature
  if (!res?.ok || !isHex(sig) || size(sig) !== 65)
    throw Error(
      error
        ? "The gas sponsor declined (" + error + ")."
        : "The gas sponsor is unavailable. Try again."
    )
  const v = Number(slice(sig, 64))
  const signer = await recoverAddress({
    hash: sigHash(signed),
    signature: {
      r: slice(sig, 0, 32),
      s: slice(sig, 32, 64),
      yParity: v >= 27 ? v - 27 : v,
    },
  })
  if (!isAddressEqual(signer, sponsorTerms.sponsor))
    throw Error("Invalid sponsor signature.")
  return fillSecpProof(signed, sponsorTerms.sponsor, sig)
}

let terms: Promise<SponsorTerms> | undefined
/** `GET /api/sponsor`, once per page. Unreadable terms fall back to the defaults and the sponsor frame. */
function sponsorTermsLive() {
  terms ??= fetch(API_BASE + "/api/sponsor")
    .then((res) => (res.ok ? res.json() : {}))
    .catch(() => ({}))
    .then(parseTerms)
  return terms
}
const REFUSED = profile + ".sponsor-refused"
/** A build flag (`VITE_QRYPT_PAYMENT=station`) or a device flag (`localStorage["qrypt.payment"] = "station"`). */
const stationForced = () =>
  import.meta.env.VITE_QRYPT_PAYMENT === "station" ||
  localStorage.getItem("qrypt.payment") === "station"
async function sponsorship(): Promise<{ kind: Sponsorship; terms: SponsorTerms }> {
  const t = await sponsorTermsLive()
  const refusedAt = Number(localStorage.getItem(REFUSED)) || null
  return {
    kind: chooseSponsorship({ forced: stationForced(), terms: t, refusedAt, now: Date.now() }),
    terms: t,
  }
}

/** Asks the gas station for test ETH. Repeats within its window send nothing new, which is fine. */
async function topUp(account: Address) {
  const res = await fetch(API_BASE + "/api/station", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ account }),
  }).catch(() => null)
  const body = res ? await json(res) : {}
  const error = text(body.error)
  if (error && text(body.code)) throw Error(error)
  if (!res?.ok)
    throw Error(
      error
        ? "The gas station declined (" + error + ")."
        : "The gas station is unavailable. Try again."
    )
  return { sent: body.sent === true, reason: text(body.reason) }
}

/**
 * Refuses to sign for an account another device has taken over. Some nodes keep a transaction signed by an old key without
 * ever including it, and it then blocks the valid one at the same nonce.
 */
function holds(key: Key, signer: Hex | null) {
  if (signer === null || signer === key.pk) return
  // This device's own rotation, which the next refresh picks up.
  if (history(key.account).some((a) => a.next === signer && !over(a)))
    throw Error("Your key has just changed. Try again in a moment.")
  throw new AccountMoved("Another device moved this account to a new key. Nothing was signed.")
}

/** A key controls its account: the onchain key, or the counterfactual address while undeployed. */
async function checkControl(key: Key) {
  const tip = await head()
  const code = await read<Hex>("eth_getCode", key.account, tip.number)
  if (isAccountCode(code)) {
    if ((await signerOf(key.account, tip.number)) !== key.pk)
      throw Error(
        "This key no longer controls the account. Restore your recovery phrase."
      )
  } else if (code !== "0x" || identityV3(key.pk).address !== key.account)
    throw Error("This key does not match the account.")
}

/** Where this driver sits among the device's accounts, and how to open its siblings. */
export type Slots = {
  slot: number
  slots(): number[]
  vaultAt(slot: number): VaultApi
}
/** Accounts of one phrase a restore looks for. A phrase seldom has more than a few. */
const MAX_ACCOUNTS = 10
/** Accounts in a row that do not exist onchain before the search stops. "Add account" never leaves even one behind. */
const ACCOUNT_GAP = 3

/** One securing rotation per account at a time, however many views ask for it. */
const securingNow = new Map<Address, Promise<void>>()

/** A service limit, such as onboarding's daily count: retrying today will not help, so nothing retries it on its own. */
class Limited extends Error {}
/**
 * `POST /api/onboard`: deploys the account at its first key's address and grants test USDC. Idempotent. A refusal
 * comes back as the service's own sentence.
 */
async function onboard(pk: Hex) {
  const res = await fetch(API_BASE + "/api/onboard", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pk }),
  }).catch(() => null)
  if (!res) throw Error("Could not reach Qrypt to set up this account. Try again.")
  const body = await json(res)
  const error = text(body.error)
  if (error && text(body.code)) throw new Limited(error)
  if (!res.ok || typeof body.account !== "string")
    throw Error(
      error
        ? "Could not set up this account (" + error + ")."
        : "Could not set up this account. Try again."
    )
}
type Setup = { running?: Promise<void>; error?: string; limited?: boolean; at: number }
/** Onboarding per account on this page: whether it is running, and why the last attempt failed, for the view to show. */
const setups = new Map<Address, Setup>()
function setUp(account: Address, pk: Hex) {
  const known = setups.get(account)
  if (known?.running) return known.running
  const running = onboard(pk).then(
    () => void setups.set(account, { at: Date.now() }),
    (e) => {
      setups.set(account, {
        error: message(e, "Could not set up this account."),
        limited: e instanceof Limited,
        at: Date.now(),
      })
      throw e
    }
  )
  setups.set(account, { running, at: Date.now() })
  return running
}
/** Seconds between automatic onboarding retries after a failure that was not a limit. */
const SETUP_RETRY_MS = 30_000
/**
 * Asks onboarding again while the account is undeployed, or deployed but never funded (a deploy that landed without its
 * grant), until it works or a limit says stop. Idempotent on the service's side.
 */
function keepSettingUp(account: Address, pk: Hex, unfunded: boolean, active: boolean) {
  if (active && !unfunded) return
  const known = setups.get(account)
  const due =
    !known ||
    (!known.running &&
      !!known.error &&
      !known.limited &&
      Date.now() - known.at > SETUP_RETRY_MS)
  if (due) void setUp(account, pk).catch(() => undefined)
}

export function hegotaDriver(vault: VaultApi, ctx: Slots): WalletDriver {
  const store = keys(vault)
  const remember = (slot: number, w: Wallet) =>
    writeMeta(slot, { phrase: phraseId(w.entropy), path: w.path, address: w.address })
  const nextSlot = () => Math.max(ctx.slot, ...ctx.slots()) + 1
  /** Seals a phrase (this wallet's, or `entropy`'s) under the passkey and stores it for `account`, signed by its key. */
  async function putRecovery(
    passkey: PasskeyKey,
    account: Address,
    entropy: Hex | undefined,
    sign: (message: string) => Promise<{ pk: Hex; signature: Hex }>
  ) {
    const record: RecoveryRecord = {
      v: 2,
      account: getAddress(account),
      ...(await store.wrapRecovery(passkey.kek, entropy)),
      prfSalt: passkey.prfSalt,
    }
    const id = recoveryId(passkey.credentialId)
    const ts = Date.now()
    const message = recoveryMessage(id, record, ts)
    const auth = await sign(message)
    const put = (member?: { account: Address; auth: { pk: Hex; signature: Hex } }) =>
      fetch(API_BASE + "/api/recovery", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, record, ts, auth, member }),
      })
    let res = await put()
    // A passkey that already recovers other accounts takes a new one only with a co-signature from one of them.
    if (res.status === 403) res = await put(await memberFor(passkey, id, account, message))
    if (!res.ok) throw Error("Recovery upload failed. Keep your recovery phrase.")
  }
  /**
   * An account the passkey already recovers, signing `message` with its current key. The passkey opens its phrase, so any
   * of them will do; the open account is asked first because its key is at hand.
   */
  async function memberFor(passkey: PasskeyKey, id: Hex, joining: Address, message: string) {
    const res = await fetch(API_BASE + "/api/recovery?id=" + id)
    const { records } = (res.ok ? await res.json() : { records: [] }) as { records: RecoveryRecord[] }
    const others = records.filter((r) => !isAddressEqual(r.account, joining))
    const open = (await store.current()).key
    const tip = await head()
    if (others.some((r) => isAddressEqual(r.account, open.account))) {
      holds(open, await signerOf(open.account, tip.number))
      return {
        account: open.account,
        auth: { pk: open.pk, signature: await store.signDigest(open, authMessage40(message)) },
      }
    }
    for (const r of others) {
      let entropy: Hex
      try {
        entropy = await store.openRecovery(passkey.kek, r)
      } catch {
        continue
      }
      const wallets = await store.wallets(entropy, 0, MAX_ACCOUNTS)
      const path = wallets.findIndex((w) => isAddressEqual(w.address, r.account))
      if (path < 0) continue
      const code = await read<Hex>("eth_getCode", r.account, tip.number)
      const index = isAccountCode(code) ? await keyIndex(wallets[path], tip.number) : 0
      if (index === null) continue
      return { account: r.account, auth: await store.signAs(entropy, path, index, authMessage40(message)) }
    }
    throw Error("This passkey already recovers other accounts, and none of them could co-sign. Keep your recovery phrase.")
  }
  /** Copies this vault's unlock wraps to every sibling vault of the same wallet (same data key). */
  async function shareProtection() {
    const shared = await store.share()
    for (const slot of ctx.slots())
      if (slot !== ctx.slot) await ctx.vaultAt(slot).adoptProtection(shared)
  }

  /** The index of the key a deployed account holds now, or null when no key a restore can reach matches. */
  async function keyIndex(w: Wallet, tag: Hex) {
    const [current, nonce] = await Promise.all([
      signerOf(w.address, tag),
      read<Hex>("eth_getTransactionCount", w.address, tag),
    ])
    return store.locate(w.entropy, w.path, current, BigInt(nonce))
  }
  /** `first`, an account at its first key, as the chain has it: on the key it holds now, due to move to a fresh one. */
  async function follow(first: Wallet, code: Hex, tag: Hex): Promise<Wallet> {
    if (code === "0x") return first
    if (!isAccountCode(code))
      throw Error("Unexpected code at an account of this phrase.")
    const index = await keyIndex(first, tag)
    if (index === null)
      throw Error(
        "Account " + (first.path + 1) + " of this phrase uses a key that is not among its first " + KEY_LIMIT + ", so Qrypt cannot restore it. Your words are right."
      )
    // At the last key there is no fresh one left. The account still opens, so its funds can move to a new phrase.
    return { ...first, index, securing: index + 1 < KEY_LIMIT }
  }

  /** The slots of this device that hold account `path` of a phrase. */
  const slotsOf = (phrase: Hex, path?: number) =>
    ctx.slots().filter((n) => {
      const m = readMeta(n)
      return m?.phrase === phrase && (path === undefined || m.path === path)
    })

  function siblings() {
    const mine = readMeta(ctx.slot)
    return mine ? slotsOf(mine.phrase) : [ctx.slot]
  }

  /**
   * Every account of a phrase that exists onchain. Account 1 always opens, and so does any account below the last one
   * that is deployed or already on this device, since its onboarding may have failed.
   */
  async function discover(entropy: Hex) {
    const tip = await head()
    const candidates: Wallet[] = []
    const codes: Hex[] = []
    let last = Math.max(0, ...slotsOf(phraseId(entropy)).map((n) => readMeta(n)!.path))
    for (;;) {
      const to = Math.min(MAX_ACCOUNTS, last + 1 + ACCOUNT_GAP)
      if (candidates.length >= to) break
      const more = await store.wallets(entropy, candidates.length, to)
      candidates.push(...more)
      codes.push(...(await Promise.all(more.map((w) => read<Hex>("eth_getCode", w.address, tip.number)))))
      last = Math.max(last, codes.findLastIndex((c) => c !== "0x"))
    }
    const found: Wallet[] = []
    for (const [path, first] of candidates.slice(0, last + 1).entries())
      found.push(await follow(first, codes[path], tip.number))
    return found
  }

  /**
   * Opens every account of the phrases under one unlock. An account this device holds already takes its slot back, and
   * spare copies of it go; the others get free slots. Nothing is written until every account has been found. Resolves to
   * the first account's slot, the only one left unlocked.
   */
  async function openPhrases(
    entropies: Hex[],
    protection: Parameters<VaultApi["create"]>[0]
  ) {
    const wallets: Wallet[] = []
    for (const entropy of entropies) wallets.push(...(await discover(entropy)))
    let free = Math.max(0, ...ctx.slots())
    const [home, ...rest] = wallets.map((w) => {
      const [held, ...spare] = slotsOf(phraseId(w.entropy), w.path)
      return { w, slot: held ?? ++free, held: held !== undefined, spare }
    })
    await vault.lock()
    await store.install(ctx.vaultAt(home.slot), home.w, protection, home.held)
    remember(home.slot, home.w)
    const shared = await ctx.vaultAt(home.slot).share()
    for (const { w, slot, held } of rest) {
      await store.adopt(ctx.vaultAt(slot), shared, w, held)
      remember(slot, w)
    }
    for (const n of [home, ...rest].flatMap((p) => p.spare)) {
      await ctx.vaultAt(n).keyStore.clear()
      removeSlot(n)
    }
    return home.slot
  }

  return {
    vault,
    network: hegota,
    signature: "leanSPHINCS",
    async create(phrase, protection) {
      const entropy = toHex(phraseToEntropy(phrase))
      const wallet = await store.wallet(entropy, 0)
      const [key] = await store.keysAt(entropy, 0, [0])
      await store.install(vault, wallet, protection)
      remember(ctx.slot, wallet)
      // The wallet opens as soon as the vault exists; a failed onboarding shows there, with a retry.
      await setUp(key.account, key.pk).catch(() => undefined)
    },
    async recover() {
      const passkey = await askPasskey()
      const res = await fetch(
        API_BASE + "/api/recovery?id=" + recoveryId(passkey.credentialId)
      )
      if (res.status === 404)
        throw Error(
          "This passkey has no Hegotá recovery. Restore with your recovery phrase instead."
        )
      if (!res.ok) throw Error("Could not reach Qrypt recovery. Try again.")
      const { records } = (await res.json()) as { records: RecoveryRecord[] }
      const phrases = new Set<Hex>()
      for (const record of records) {
        try {
          phrases.add(await store.openRecovery(passkey.kek, record))
        } catch {
          /* Not sealed under this passkey. */
        }
      }
      if (!phrases.size)
        throw Error("This passkey cannot open its saved recovery.")
      // A passkey holds every phrase saved under it, so a replaced recovery phrase and the old one both come back.
      return openPhrases([...phrases], { passkey })
    },
    async restore(phrase, protection) {
      return openPhrases([toHex(phraseToEntropy(phrase))], protection)
    },
    async reclaim() {
      const { wallet } = await store.current()
      // The rotation that lost may still be waiting for its outcome, and the next one must not join it.
      await securingNow.get(wallet.address)?.catch(() => undefined)
      const tip = await head()
      const code = await read<Hex>("eth_getCode", wallet.address, tip.number)
      await store.save(await follow(wallet, code, tip.number))
    },
    siblings,
    async remove() {
      const accounts: Address[] = []
      await exclusive(async () => {
        for (const n of siblings()) {
          const meta = readMeta(n)
          await ctx.vaultAt(n).keyStore.clear()
          removeSlot(n)
          if (!meta) continue
          localStorage.removeItem(journal(meta.address))
          accounts.push(meta.address)
        }
      })
      await vault.lock()
      await forgetSites(accounts)
    },
    async addAccount() {
      const { wallet } = await store.current()
      const id = phraseId(wallet.entropy)
      const taken = ctx
        .slots()
        .map(readMeta)
        .flatMap((m) => (m?.phrase === id ? [m.path] : []))
      const path = Math.max(wallet.path, ...taken) + 1
      if (path >= MAX_ACCOUNTS)
        throw Error("This phrase already has " + MAX_ACCOUNTS + " accounts.")
      const account = await store.wallet(wallet.entropy, path)
      const [first] = await store.keysAt(wallet.entropy, path, [0])
      const tip = await head()
      // A restore stops looking after a gap, so the accounts of a phrase come into being in order.
      const { address: previous } = await store.wallet(wallet.entropy, path - 1)
      if (!isAccountCode(await read<Hex>("eth_getCode", previous, tip.number)))
        throw Error("Account " + path + " of this phrase is still being set up. Open it and finish that first.")
      // It may exist already, on a key another device moved it to.
      const next = await follow(account, await read<Hex>("eth_getCode", account.address, tip.number), tip.number)
      const slot = nextSlot()
      const shared = await store.share()
      await store.adopt(ctx.vaultAt(slot), shared, next)
      remember(slot, next)
      await vault.lock()
      await ctx.vaultAt(slot).openShared(shared)
      void setUp(next.address, first.pk).catch(() => undefined)
      return slot
    },
    async refresh(local) {
      const current = await store.current()
      let key = current.key
      let securing = current.wallet.securing
      local(display(key.account, key.pk))
      if (!readMeta(ctx.slot)) remember(ctx.slot, current.wallet)
      const tip = await head()
      const state = await accountState(key.account, tip)
      const attempt = await settle(key.account, state.block, state.nonce)
      if (state.signer) {
        const followed = await store.reconcile(key, state.signer, (pk) => {
          const tries = history(key.account).filter((a) => a.next === pk)
          if (tries.some((a) => a.status === "included" || a.status === "unconfirmed")) return "yes"
          return tries.every(over) ? "no" : "unknown"
        })
        key = followed.key
        securing = followed.securing
      } else if (identityV3(key.pk).address !== key.account)
        throw Error("This key does not match the account.")
      const { kind: sponsored, terms: live } = await sponsorship()
      const authorize = async (message: string) => {
        const tag = (await head()).number
        if (state.active) holds(key, await signerOf(key.account, tag))
        return { pk: key.pk, signature: await store.signDigest(key, authMessage40(message)) }
      }
      const price = state.base * 2n + TIP_WEI + OWN_WEI

      const usdcHeld = state.holdings.find((h) => isAddressEqual(h.address, usdc.address))?.balance
      const unfunded =
        state.active && state.nonce <= 1n && state.funds === 0n && usdcHeld === 0n
      if (key.index === 0) keepSettingUp(key.account, key.pk, unfunded, state.active)
      const setupState = setups.get(key.account)
      const setup: View["setup"] = state.active
        ? null
        : {
            running: !!setupState?.running,
            error: setupState?.error,
            retry: () => setUp(key.account, key.pk),
          }

      const balance = (now: AccountState, asset: Currency) => {
        const held = now.holdings.find((h) =>
          isAddressEqual(h.address, asset.address)
        )
        if (!held || held.balance === null)
          throw Error(
            asset.symbol + " balance unavailable. Refresh and try again."
          )
        return held.balance
      }
      type Spend = {
        eth: bigint
        tokens?: { asset: Currency; value: bigint }[]
      }
      /** One way to pay for an intent, built against an account state. */
      type Planned = BuiltV3 & { payer: FeePayer; spend: Spend }
      type Maker = (payer: FeePayer, now: AccountState) => Planned
      const paymentOf = (payer: FeePayer): PaymentV3 =>
        payer === "self" ? { kind: "self" } : { kind: payer, ...sponsorTerms }
      const base = (now: AccountState, extraProofs?: Hex[]) => ({
        chainId: hegota.chainId,
        account: key.account,
        publicKey: key.pk,
        nonce: now.nonce,
        fees: { maxFeePerGas: price, priorityFeePerGas: TIP_WEI },
        extraProofs,
      })
      const callsMaker =
        (calls: CallV3[], spend: Spend, atomic?: boolean, extraProofs?: Hex[]): Maker =>
        (payer, now) => ({
          ...buildV3({ ...base(now, extraProofs), calls, atomic, payment: paymentOf(payer) }),
          payer,
          spend,
        })
      /** The station's top-up counts as ETH the account will have; it lands before the transaction is signed. */
      const projected = (now: AccountState, payer: FeePayer) =>
        payer === "station"
          ? { ...now, funds: now.funds + topUpFor(now.funds, live.station) }
          : now
      function afford(now: AccountState, p: Planned) {
        if (p.tx.maxFee > (live.maxFeeWei ?? FEE_CAP))
          throw Error("Network fees are unusually high. Try again later.")
        const fee = p.payer === "sponsor" ? 0n : p.tx.maxFee
        if (now.funds < p.spend.eth + fee)
          throw Error(
            p.payer === "sponsor" || p.spend.eth
              ? "Not enough test ETH for this amount and the network fee."
              : "Add test ETH or test USDC to cover the network fee."
          )
        for (const t of p.spend.tokens ?? [])
          if (balance(now, t.asset) < t.value)
            throw Error(
              "Not enough test " + t.asset.symbol + " for this amount."
            )
        const fromUsdc = (p.spend.tokens ?? [])
          .filter((t) => isAddressEqual(t.asset.address, usdc.address))
          .reduce((sum, t) => sum + t.value, 0n)
        if (p.payer !== "self" && balance(now, usdc) < p.repay + fromUsdc)
          throw Error("Add test ETH or test USDC to cover the network fee.")
      }
      /**
       * Sponsorship first, so an account needs no ETH: the sponsor's pay frame, or the gas station when the pool refuses
       * that frame. The account pays in test ETH only when it holds too little test USDC for the repay.
       */
      function plan(make: Maker): Planned {
        const attemptWith = (payer: FeePayer) => {
          const now = projected(state, payer)
          const p = make(payer, now)
          afford(now, p)
          return p
        }
        try {
          return attemptWith(sponsored)
        } catch (e) {
          try {
            return attemptWith("self")
          } catch {
            throw e
          }
        }
      }
      function review(
        intent: Review["intent"],
        make: Maker,
        opts: {
          next?: Key
          label: string
          to?: Address
          deadline?: bigint
        }
      ) {
        if (!state.active)
          throw Error("Your account is still being set up. Try again in a moment.")
        if (securing && !opts.next)
          throw Error(
            "Your wallet is moving to a fresh key. Try again in a moment."
          )
        const planned = plan(make)
        const reviewed = planned.payer === "self" ? undefined : planned.repay
        const fresh = async () => {
          const now = await accountState(key.account, await head())
          holds(key, now.signer)
          if (
            opts.deadline !== undefined &&
            BigInt(Math.floor(Date.now() / 1000)) + 30n >= opts.deadline
          )
            throw Error("Quote expired. Review the swap again.")
          if (
            history(key.account)[0]?.status === "pending" ||
            now.nonce !== planned.tx.nonce ||
            !now.active ||
            now.base + TIP_WEI > price
          )
            throw Error("Account or fees changed. Review again.")
          return now
        }
        const unlocked = async () => {
          if (
            (await vault.state()) !== "unlocked" ||
            (await store.current()).key.pk !== key.pk
          )
            throw Error("Unlock and review again.")
        }
        const send = (signed: HegotaTx, p: Planned) =>
          submit(key.account, signed, {
            kind: intent.kind,
            label: opts.label,
            to: opts.to,
            next: opts.next?.pk,
            frames: p.tx.frames.length,
            payer: p.payer === "sponsor" ? sponsorTerms.sponsor : key.account,
            via: p.payer,
            fee: p.payer === "self" ? undefined : amount(p.repay, usdc),
          })
        /** Tops the account up with test ETH unless it already holds enough, then self-pays and repays in test USDC. */
        async function viaStation() {
          let now = await fresh()
          let p = make("station", projected(now, "station"))
          if (now.funds < p.spend.eth + p.tx.maxFee) {
            const { sent, reason } = await topUp(key.account)
            const need = p.spend.eth + p.tx.maxFee
            // A refused top-up may still be one from a moment ago on its way, so it gets a short wait too.
            const end = Date.now() + (sent ? 180_000 : 30_000)
            while (now.funds < need) {
              if (Date.now() > end)
                throw Error(
                  sent
                    ? "The gas station's test ETH has not arrived yet. Try again in a minute."
                    : "The gas station did not top up this account" + (reason ? " (" + reason + ")." : ".")
                )
              await new Promise((r) => setTimeout(r, 3000))
              now = await fresh()
            }
            p = make("station", now)
          }
          if (reviewed !== undefined && p.repay > reviewed)
            throw Error("Network fees changed. Review again.")
          afford(now, p)
          const signed = await store.sign(key, p.tx, opts.next)
          afford(await fresh(), p)
          await unlocked()
          return send(signed, p)
        }
        return {
          intent,
          maximumFee: planned.tx.maxFee,
          sponsorFee: reviewed,
          payer: planned.payer,
          approve: () =>
            exclusive(async () => {
              if (planned.payer === "station") return viaStation()
              afford(await fresh(), planned)
              const signed = await store.sign(key, planned.tx, opts.next)
              afford(await fresh(), planned)
              await unlocked()
              if (planned.payer === "self") return send(signed, planned)
              const cosigned = await cosign(signed)
              try {
                return await send(cosigned, planned)
              } catch (e) {
                if (
                  !(e instanceof Refused) ||
                  !refusesSponsorFrame(e.reason) ||
                  !live.station.enabled
                )
                  throw e
                // The public mempool took no sponsor frame: this device moves to the gas station for an hour.
                console.warn("Hegotá RPC refused the sponsor frame (" + e.reason + "). Using the gas station.")
                localStorage.setItem(REFUSED, String(Date.now()))
                forget(key.account, txHash(cosigned))
                return viaStation()
              }
            }),
        } satisfies Review
      }
      const approval = (digest: Hex) =>
        review(
          { kind: "sign", digest },
          callsMaker([approveHashCall(digest)], { eth: 0n }),
          { label: "App signature" }
        )

      /** Everything the account holds that Qrypt knows how to move, to `to`, in one atomic batch. */
      function sweep(to: Address, left: Replacement["left"]) {
        const heldIn = (now: AccountState): SweepAssets => ({
          eth: now.funds,
          tokens: now.holdings.flatMap((h) =>
            h.balance && h.balance > 0n
              ? [{ token: h.address, amount: h.balance }]
              : []
          ),
        })
        const make: Maker = (payer, now) => {
          const s = buildSweepV3(
            { ...base(now), payment: paymentOf(payer) },
            to,
            heldIn(now)
          )
          const spend: Spend = {
            eth: s.moved.eth,
            tokens: s.moved.tokens.map((t) => ({ asset: token(t.token), value: t.amount })),
          }
          return { tx: s.tx, repay: s.repay, payer, spend }
        }
        const planned = plan(make)
        return {
          left,
          review: review(
            {
              kind: "sweep",
              to,
              eth: planned.spend.eth,
              tokens: (planned.spend.tokens ?? [])
                .filter((t) => t.value > 0n)
                .map((t) => ({ token: t.asset, value: t.value })),
              left,
            },
            make,
            { label: "Everything to your new account", to }
          ),
        }
      }
      return {
        account: display(key.account, key.pk),
        state: { active: state.active, funds: state.funds, block: state.block },
        setup,
        attempt,
        history: history(key.account),
        holdings: state.holdings,
        transfers: () => recentTransfers(key.account, state.block),
        payment(to, value, asset) {
          if (
            value <= 0n ||
            isAddressEqual(to, key.account) ||
            BigInt(to) === 0n
          )
            throw Error("Choose another recipient and a positive amount.")
          const t = asset ? token(asset) : undefined
          return review(
            { kind: "send", to, value, token: t },
            callsMaker(
              [t ? erc20TransferCall(t.address, to, value) : paymentCall(to, value)],
              t ? { eth: 0n, tokens: [{ asset: t, value }] } : { eth: value }
            ),
            { label: amount(value, t), to }
          )
        },
        async swap(value, from, to) {
          const input = from ? token(from) : undefined,
            output = to ? token(to) : undefined
          const route = findRoute(uniswap, from ?? NATIVE, to ?? NATIVE)
          if (!route || value <= 0n || value >= 2n ** 128n)
            throw Error("Choose a valid amount and two different assets.")
          const q = await poolQuote(client, uniswap, route, value)
          const minimum = minOut(q.amountOut, 50)
          if (minimum <= 0n) throw Error("Swap output is too small.")
          const deadline = BigInt(Math.floor(q.quotedAt / 1000) + 300)
          const raw = swapCalls(uniswap, route, value, minimum, deadline, {
            in: input?.symbol ?? "ETH",
            out: output?.symbol ?? "ETH",
          })
          // One atomic batch: the approvals roll back with a failed swap. A sponsor repay runs before it, outside.
          const calls = raw.map((c, i): CallV3 => ({
            to: c.to,
            value: c.value ?? 0n,
            data: c.data ?? "0x",
            execution: c.gas?.execution ?? 120_000n,
            state: STORAGE_SET_GAS * (i === raw.length - 1 ? 4n : 2n),
          }))
          return review(
            {
              kind: "swap",
              input,
              output,
              value,
              expected: q.amountOut,
              minimum,
              deadline,
            },
            callsMaker(
              calls,
              input ? { eth: 0n, tokens: [{ asset: input, value }] } : { eth: value },
              true
            ),
            {
              label: amount(value, input) + " to " + (output?.symbol ?? "ETH"),
              deadline,
            }
          )
        },
        mint(address, value) {
          const t = token(address)
          if (value <= 0n || value > 10n ** BigInt(t.decimals + 6))
            throw Error("Choose a test amount up to one million.")
          return review(
            { kind: "mint", token: t, value },
            callsMaker([mintCall(t.address, key.account, value)], { eth: 0n }),
            { label: amount(value, t) }
          )
        },
        async approval(digest) {
          if (!isHex(digest) || size(digest) !== 32)
            throw Error("Expected a 32-byte message hash.")
          return state.active && (await isApproved(key.account, digest))
            ? null
            : approval(digest)
        },
        async signMessage(digest) {
          if (!isHex(digest) || size(digest) !== 32)
            throw Error("Expected a 32-byte message hash.")
          if (!(state.active && (await isApproved(key.account, digest)))) {
            const settledAttempt = await settled(
              key.account,
              await approval(digest).approve()
            )
            if (
              settledAttempt.status !== "included" ||
              !(await isApproved(key.account, digest))
            )
              throw Error("The account did not approve this message.")
          }
          // The approval lives onchain and `isValidSignature` ignores the bytes, so the current key stands in for them.
          return key.pk
        },
        authorize,
        async saveRecovery() {
          const existing = await vault.passkey()
          if (existing) {
            await putRecovery(
              await askPasskey(existing.credentialId),
              key.account,
              undefined,
              authorize
            )
            return
          }
          const created = existing
            ? null
            : await createPasskey("Qrypt " + key.account.slice(0, 10))
          const passkey = created?.ok ? created.key : null
          if (!passkey)
            throw Error("This passkey cannot encrypt a recovery phrase.")
          await putRecovery(passkey, key.account, undefined, authorize)
          await vault.addPasskey(passkey)
          await shareProtection()
        },
        securing,
        phrase: (unlock) => store.phrase(unlock),
        rotateSoon: store.rotateSoon(key),
        async rotate() {
          if (!state.active)
            throw Error("Your account is still being set up. Try again in a moment.")
          const next = await store.next(key)
          const { calls, extraProofs } = rotationCallsV3(next.pk)
          return review(
            { kind: "rotate" },
            callsMaker(calls, { eth: 0n }, false, extraProofs),
            { next, label: "Key " + next.index }
          )
        },
        /** Moves a restored account to the next key index before anything else, then waits for it to land. */
        secure() {
          if (!securing) return Promise.resolve()
          const running = securingNow.get(key.account)
          if (running) return running
          const job = (async () => {
            const next = await store.next(key)
            const { calls, extraProofs } = rotationCallsV3(next.pk)
            const rotation = () =>
              review(
                { kind: "rotate" },
                callsMaker(calls, { eth: 0n }, false, extraProofs),
                { next, label: "Key " + next.index }
              )
            let ready: Review
            try {
              ready = rotation()
            } catch (e) {
              // Nothing to pay the fee with: ask onboarding for its test USDC grant, then try once more.
              const { wallet } = await store.current()
              const [first] = await store.keysAt(wallet.entropy, wallet.path, [0])
              await setUp(key.account, first.pk).catch(() => undefined)
              const now = await accountState(key.account, await head())
              if (balance(now, usdc) === 0n && now.funds === 0n) throw e
              state.holdings = now.holdings
              state.funds = now.funds
              ready = rotation()
            }
            const sent = await ready.approve().catch((e) => {
              // It may have been taken, or another device may have used this nonce first. Only the chain can tell.
              const latest = history(key.account)[0]
              if (latest?.status === "pending" && latest.next === next.pk) return latest.hash
              throw e
            })
            const done = await settled(key.account, sent)
            if (done.status !== "included")
              throw Error("Securing your wallet did not go through. Try again.")
            // An upstream behind the one that answered the receipt may still report the old key for a few blocks.
            const end = Date.now() + 60_000
            while ((await signerOf(key.account, (await head()).number)) !== next.pk) {
              if (Date.now() > end) break
              await new Promise((r) => setTimeout(r, 3000))
            }
            await store.reconcile(key, next.pk, () => "yes")
          })().finally(() => securingNow.delete(key.account))
          securingNow.set(key.account, job)
          return job
        },
        async replace(phrase) {
          const entropy = toHex(phraseToEntropy(phrase))
          const mine = await store.entropy()
          if (entropy === mine)
            throw Error("That is your current recovery phrase. Choose a new one.")
          if (!state.active)
            throw Error("Your account is still being set up. Try again in a moment.")
          const target = await store.wallet(entropy, 0)
          const [first] = await store.keysAt(entropy, 0, [0])
          const others = await otherHoldings(key.account, state.block)
          const { left, review: sweepReview } = sweep(getAddress(target.address), others)
          const slot = nextSlot()
          /**
           * Nothing is stored until the user approves. Then the new phrase gets its own slot, and its passkey recovery when
           * this wallet uses one, before any funds move; if either fails, the slot is removed again and nothing moved.
           */
          const approve = async () => {
            const slotVault = ctx.vaultAt(slot)
            await store.adopt(slotVault, await store.share(), target)
            try {
              const existing = await vault.passkey()
              if (existing)
                await putRecovery(
                  await askPasskey(existing.credentialId),
                  target.address,
                  entropy,
                  async (message) => store.signAs(entropy, 0, 0, authMessage40(message))
                )
            } catch (e) {
              await slotVault.keyStore.clear()
              throw e
            }
            remember(slot, target)
            const before = history(key.account)[0]?.hash
            try {
              const hash = await sweepReview.approve()
              void setUp(target.address, first.pk).catch(() => undefined)
              return hash
            } catch (e) {
              // Keep the new phrase if the sweep may be on its way to it; drop the slot only when nothing was sent.
              const latest = history(key.account)[0]
              if (latest?.hash === before || latest?.status === "rejected") {
                await slotVault.keyStore.clear()
                localStorage.removeItem(prefix + slot + ".meta")
              }
              throw e
            }
          }
          return {
            slot,
            account: getAddress(target.address),
            left,
            review: { ...sweepReview, approve },
          } satisfies Replacement
        },
        async checkProof() {
          await checkControl(key)
          await authorize("Qrypt Hegotá key check " + toHex(random(8)))
        },
      } satisfies View
    },
  }
}
