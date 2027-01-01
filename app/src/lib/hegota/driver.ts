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
  maxGas,
  paymentCall,
  rotationCallsV3,
  valueOut,
  type BuiltV3,
  type CallV3,
  type PaymentV3,
  type SweepAssets,
} from "../../../../packages/protocol/src/hegota-account"
import { authMessage40 } from "../../../../packages/protocol/src/hegota-account/server"
import { hegota } from "../../../../packages/protocol/src/hegota-network"
import {
  decodeHegota,
  encodeHegota,
  fillSecpProof,
  sigHash,
  txHash,
  type HegotaTx,
} from "../../../../packages/protocol/src/hegota"
import {
  AccountMoved,
  FeeChanged,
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
import { api } from "../api"
import { networkId } from "../../../../packages/protocol/src/networks"
import { findRoute, quote as poolQuote, swapCalls } from "../swap"
import { minOut, NATIVE } from "../uniswap-v4"
import { keys, exclusive, phraseId, pool, profile, KEY_LIMIT, type Key, type Wallet } from "./keys"
import { phraseToEntropy } from "./phrase"
import { readMeta, removeSlot, writeMeta } from "./slots"
import { forgetSites } from "../connect/sites"
import { ahead, read, RpcRejection } from "./rpc"
import { keep } from "../storage"
import { amount, sponsor, token, uniswap, usdc } from "./assets"
import {
  REPRICE,
  SPONSOR_OFF,
  TOO_DEAR,
  outbid,
  parseTerms,
  refusal,
  standing,
  feeLine,
  type Fee,
  type Fees,
  type SponsorTerms,
  LATE_BLOCKS,
  HAS_ETH,
  STATION_SILENT,
  TO_SEND_NOW,
  about,
  needsFunds,
  wantsFunds,
  type Unsettled,
} from "./payment"
import { clearMove, readMove, writeMove, type Move } from "./move"
import {
  accountState,
  block,
  client,
  frameSucceeded,
  head,
  holdings,
  isAccountCode,
  isApproved,
  otherHoldings,
  receipt,
  recentTransfers,
  signerOf,
  type AccountState,
} from "./chain"

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/**
 * A few wei per gas that make this page's transactions its own. Two devices that restore at once would otherwise sign the
 * same bytes, and both would take the one receipt for theirs.
 */
const OWN_WEI = BigInt(toHex(random(4))) % 1_048_576n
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
  /** Its nonce, its fee and price per gas, and the block it was sent at, to tell a dropped transaction from a slow one. */
  nonce?: string
  maxFee?: string
  price?: string
  tip?: string
  sent?: number
  /** The test ETH the gas station was to send for it, which says what the account held when it was priced. */
  topUp?: string
  /** The transfer the gas station made for it, once it has said so. */
  paidBy?: Hex
  /** The block at which the wallet first saw the account's nonce past it. */
  passed?: number
  /** The signed bytes, until it settles, so a closed tab can still deliver them. Resending costs no signature. */
  raw?: Hex
  /** A rotation's new key, so the wallet adopts only rotations this device made. */
  next?: Hex
  /** It was held up once, so the user may have given up on it, or been told that sending it again cannot pay twice. */
  late?: boolean
}
/** An attempt that never changed the account and never will. */
const over = (a: Attempt) => ["rejected", "dropped", "failed"].includes(a.status)
const journal = (address: Address) =>
  profile + ".activity." + getAddress(address)
function history(address: Address): Attempt[] {
  const entries = JSON.parse(localStorage.getItem(journal(address)) ?? "[]")
  return Array.isArray(entries) ? entries : []
}
function write(address: Address, entries: Attempt[]) {
  const kept = entries.slice(0, 50).map((a) => ({
    ...a,
    raw: unsettled(a) ? a.raw : undefined,
    late: a.late || a.status === "delayed" || undefined,
  }))
  keep(localStorage, journal(address), JSON.stringify(kept))
}
const unsettled = (a: Attempt): a is Attempt & Unsettled =>
  a.status === "pending" || a.status === "delayed"
/** A block holds it, whatever its frames did there. */
const landed = (a: Attempt) =>
  a.status === "included" || a.status === "failed" || a.status === "unconfirmed"
const find = (address: Address, hash: Hex) => history(address).find((a) => a.hash === hash)
/** Changes an entry that can still land, in place. Reads it afresh: another view may have settled it, and that stands. */
const update = (address: Address, hash: Hex, change: (a: Unsettled) => Partial<Attempt>) =>
  write(address, history(address).map((a) => (a.hash === hash && unsettled(a) ? { ...a, ...change(a) } : a)))
const forget = (address: Address, hash: Hex) =>
  write(address, history(address).filter((a) => a.hash !== hash))
/** No client is sure to queue a second transaction of an account, so the next one waits for the first. */
function assertIdle(address: Address) {
  const first = history(address).find((a) => a.status === "pending")
  if (first)
    throw new Changed(
      "Your last transaction (" + first.label + ") is still waiting for a block. The network takes one at a time from an account, so try again once it is included."
    )
}

/** Blocks for which a dropped transaction that nothing explains is still looked up: about a day. */
const DOUBT_BLOCKS = 7200
/**
 * Settles every attempt that can still land, at block `at` where the account's nonce is `nonce`. Older ones too: a delayed
 * transaction and the one sent after it share a nonce, and either may be the one that lands. A block that holds one rules
 * out the others. While none is known to have landed, a dropped one may only be waiting for a node that is behind.
 * Resolves to the newest attempt, with the one that landed `instead` of it.
 */
async function settle(address: Address, at: number, nonce: bigint): Promise<Activity | null> {
  const instead = (a: Attempt) => history(address).find((b) => b.nonce === a.nonce && landed(b))
  const doubted = (a: Attempt) =>
    (a.status === "dropped" && at - (a.passed ?? 0) < DOUBT_BLOCKS && !instead(a)) ||
    (a.status === "unconfirmed" && at - (a.block ?? 0) < DOUBT_BLOCKS)
  // The receipts travel together. What they mean is decided in order, since one that landed rules out the ones after it.
  const looks = history(address)
    .filter((a) => unsettled(a) || doubted(a))
    .map((a) => ({ a, found: lookUp(a.hash, at) }))
  await Promise.allSettled(looks.map((l) => l.found))
  for (const { a, found } of looks)
    if (unsettled(a) || doubted(a)) look(address, a, await found, at, nonce)
  for (const a of history(address))
    if (unsettled(a) && instead(a)) update(address, a.hash, () => ({ status: "dropped", passed: at }))
  const [latest] = history(address)
  return latest ? { ...latest, instead: latest.status === "dropped" ? instead(latest) : undefined } : null
}

/** An attempt's receipt, and the block it names unless that is later than `at`. */
async function lookUp(hash: Hex, at: number) {
  const r = await receipt(hash)
  return { r, holder: r && Number(r.blockNumber) <= at ? await block(r.blockNumber) : null }
}
/** One attempt's receipt: every frame must succeed, paid by the expected payer. */
function look(address: Address, attempt: Attempt, { r, holder }: Awaited<ReturnType<typeof lookUp>>, at: number, nonce: bigint) {
  if (!r) return update(address, attempt.hash, (a) => standing(a, { block: at, nonce }))
  if (Number(r.blockNumber) > at) return
  if (r.transactionHash.toLowerCase() !== attempt.hash || holder?.hash !== r.blockHash)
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
  // A node of another client may leave the frames out, so the next answer decides.
  if (frames?.length !== attempt.frames && at - Number(r.blockNumber) < LATE_BLOCKS) return
  const outcome: Partial<Attempt> = {
    status:
      frames?.length !== attempt.frames
        ? "unconfirmed"
        : frames.every(frameSucceeded)
          ? "included"
          : "failed",
    block: Number(r.blockNumber),
    ...(!attempt.fee &&
      r.effectiveGasPrice && {
        fee: formatEther(BigInt(r.gasUsed) * BigInt(r.effectiveGasPrice)) + " ETH",
      }),
  }
  write(address, history(address).map((a) => (a.hash === attempt.hash ? { ...a, ...outcome } : a)))
}

/** Waits for a submitted transaction to settle. */
async function settled(address: Address, hash: Hex) {
  const end = Date.now() + 180_000
  while (Date.now() < end) {
    const { number } = await block("latest")
    const [nonce, funds] = await Promise.all([
      read<Hex>("eth_getTransactionCount", address, number),
      read<Hex>("eth_getBalance", address, number),
    ])
    await settle(address, Number(number), BigInt(nonce))
    await nudge(address, BigInt(funds), BigInt(nonce), Number(number))
    const found = find(address, hash)
    if (found && !unsettled(found)) return found
    await sleep(3000)
  }
  throw Error(
    "Still waiting for inclusion. Check Activity before trying again."
  )
}

/** The most the account can lose to a transaction: its values, and its maximum fee unless the sponsor pays it. */
const needs = (tx: HegotaTx, via?: FeePayer) => valueOut(tx) + (via === "sponsor" ? 0n : tx.maxFee)
const TOP_UP_MS = 180_000
/** How long the same bytes are offered again: a few blocks, for the nodes behind the RPC to agree. */
const RESEND_MS = 60_000
const MAY_ARRIVE = " Your transaction may still arrive. Check Activity before you send it again."
/** A node holds another transaction at this nonce, so only one that pays more replaces it. */
class Outbid extends Error {}

/**
 * Hands an attempt's bytes to the station or the network, noting who may hold them. Until an answer comes that is unknown,
 * and it stays unknown if none does. An answer other than yes changes nothing.
 */
async function offer(address: Address, hash: Hex, give: () => Promise<unknown>) {
  const before = find(address, hash)?.seen
  if (!before) update(address, hash, () => ({ seen: "maybe" }))
  try {
    await give()
  } catch (e) {
    if (e instanceof Answered || e instanceof RpcRejection) update(address, hash, () => ({ seen: before }))
    throw e
  }
  update(address, hash, () => ({ seen: "held", why: undefined }))
}
/** Hands the bytes to the RPC. A node that has them already is as good as one that takes them. */
const broadcast = (raw: Hex) =>
  read<Hex>("eth_sendRawTransaction", raw).then(
    () => undefined,
    (e) => {
      if (!/already known|already imported|known transaction/i.test(message(e, ""))) throw e
    }
  )

/**
 * Delivers a recorded attempt: waits until its test ETH is there, then offers the same bytes until a node takes them. The
 * RPC fronts many nodes of several clients, so one may refuse what the next takes: it has not seen the top-up yet, or its
 * first check of a proof timed out. It never signs again. Bytes someone may hold can still land, so then the attempt ends
 * `delayed` and not `rejected`.
 */
async function deliver(address: Address, { hash, raw, via }: Attempt & { raw: Hex }) {
  const tx = decodeHegota(raw)
  let funded = via !== "station"
  let end = Date.now() + (funded ? RESEND_MS : TOP_UP_MS)
  /** The last node asked has only room for transactions that tip more. */
  let busy = false
  let twice = false
  /** Set aside, `beaten` when a replacement has to pay more than this one did. */
  const give = (error: Error, beaten = false) => {
    update(address, hash, () => ({
      status: find(address, hash)?.seen ? "delayed" : "rejected",
      ...(beaten && { seen: "held" }),
    }))
    throw about(error, hash)
  }
  for (let a = find(address, hash); a && unsettled(a); a = find(address, hash)) {
    try {
      const [funds, nonce] = await Promise.all([
        read<Hex>("eth_getBalance", address, "latest"),
        read<Hex>("eth_getTransactionCount", address, "latest"),
      ])
      if (BigInt(nonce) > tx.nonce) return
      twice = paysTwice(a, raw, BigInt(funds))
      if (!twice && BigInt(funds) >= needs(tx, via) && !(await unpaid(a, raw, BigInt(funds)))) {
        if (!funded) end = Date.now() + RESEND_MS
        funded = true
        await offer(address, hash, () => broadcast(raw))
        return
      }
    } catch (e) {
      const reason = message(e, "")
      console.warn("Hegotá RPC did not take the transaction: " + reason)
      busy = /underpriced/i.test(reason) && !/replac/i.test(reason)
      if (/replac/i.test(reason))
        give(new Outbid("The network still holds an earlier transaction from this account. Replacing it costs a little more. Review it again."), true)
    }
    if (twice) give(new Changed(ETH_ARRIVED_MAYBE))
    if (Date.now() > end)
      give(
        Error(
          !funded
            ? "The test ETH for the network fee has not arrived yet." + MAY_ARRIVE
            : find(address, hash)?.seen
              ? "The network has not taken this transaction yet." + MAY_ARRIVE
              : busy
                ? "The network is very busy and did not take this transaction. Nothing was sent. Try again in a few minutes."
                : "The network rejected this transaction. Refresh and review it again."
        )
      )
    await sleep(3000)
  }
}

/** Attempts the gas station has answered this page about, and when each of the others may be shown to it again. */
const shown = new Set<Hex>()
const resting = new Map<Hex, { until: number; ms: number }>()
/** Half a minute, then twice as long each time, up to ten. `stale` bytes are never funded later. */
function rest(hash: Hex, e: unknown) {
  const ms = e instanceof Stale ? Infinity : Math.min(2 * (resting.get(hash)?.ms ?? 15_000), 600_000)
  resting.set(hash, { until: Date.now() + ms, ms })
}
/** What the account held when the attempt was priced. Unknown for one that an earlier version recorded. */
const heldFor = (a: Attempt, raw: Hex) => (a.topUp ? needs(decodeHegota(raw)) - BigInt(a.topUp) : undefined)
/**
 * Test ETH from elsewhere would pay a fee that the transaction also repays in test USDC. The station sends exactly what is
 * missing, so any other rise is not its doing. Once it has said yes, `unpaid` looks for its transfer instead.
 */
function paysTwice(a: Attempt, raw: Hex, funds: bigint) {
  if (a.via !== "station" || a.seen === "held") return false
  const all = needs(decodeHegota(raw))
  return funds !== all && funds > (heldFor(a, raw) ?? all)
}
/** The station said yes, but the network lost its transfer, and other test ETH has come in that covers the fee. */
const unpaid = async (a: Attempt, raw: Hex, funds: bigint) =>
  a.via === "station" && a.seen === "held" && !!a.paidBy && funds > needs(decodeHegota(raw)) && !(await read("eth_getTransactionReceipt", a.paidBy))
const askStation = (address: Address, hash: Hex, raw: Hex) => {
  const a = find(address, hash)
  const held = a && a.seen !== "held" ? heldFor(a, raw)?.toString() : undefined
  const ask = async () => {
    const { topUp } = (await askSponsor("/api/station", raw, held)) as { topUp?: { sent?: boolean; hash?: unknown } }
    const paidBy = topUp?.sent && isHex(topUp.hash) ? topUp.hash : undefined
    if (paidBy) update(address, hash, () => ({ paidBy }))
  }
  return offer(address, hash, ask).then(() => void shown.add(hash))
}
/**
 * Has the gas station fund a recorded attempt. What it refuses while nobody else may hold the bytes is forgotten. After a
 * lost answer the station may hold them, so the attempt stays, and asking about the same ones again never pays twice.
 */
async function fund(address: Address, { hash, raw }: { hash: Hex; raw: Hex }) {
  for (let tries = 0; ; tries++) {
    try {
      return await askStation(address, hash, raw)
    } catch (e) {
      const { seen } = find(address, hash) ?? {}
      if (e instanceof Refused) {
        if (!seen) {
          forget(address, hash)
          throw e instanceof Richer ? new Changed(ETH_ARRIVED) : e
        }
        if (e instanceof Richer) {
          update(address, hash, () => ({ status: "delayed" }))
          throw about(new Changed(ETH_ARRIVED_MAYBE), hash)
        }
        // Only a limit is final here. Anything else can mean that this very attempt has landed, which `deliver` finds out.
        if (!wantsFunds(e)) return
        rest(hash, e)
        update(address, hash, () => ({ status: "delayed" }))
        e.message += MAY_ARRIVE
        throw about(e, hash)
      }
      if (tries < 2) {
        await sleep(3000)
        continue
      }
      rest(hash, e)
      const why = seen ? "The gas station did not answer." + MAY_ARRIVE : STATION_SILENT
      update(address, hash, () => ({ status: "delayed", why: seen ? undefined : why }))
      throw about(needsFunds(Error(why + (seen ? "" : TO_SEND_NOW), { cause: e })), hash)
    }
  }
}
/**
 * Picks up a delivery nobody is making, such as one a closed tab left or a silent station held up: the newest attempt that
 * can still land is shown to the gas station if its test ETH is missing, and to the network otherwise. Both take the same
 * bytes twice.
 */
async function nudge(address: Address, funds: bigint, nonce: bigint, at: number) {
  await navigator.locks.request(profile, { ifAvailable: true }, async (idle) => {
    const a = history(address).find(unsettled)
    if (!idle || !a?.raw || a.nonce !== String(nonce)) return
    const { hash, raw } = a
    const paid = funds >= needs(decodeHegota(raw), a.via)
    // Nobody is known to have taken it, so the test ETH is the user's own. Its bytes also repay the sponsor, which has paid
    // nothing. Without what the account held when it was priced, the station could not tell either.
    const unknown = !paid && a.via === "station" && a.seen !== "held" && !a.topUp
    if (unknown || paysTwice(a, raw, funds) || (paid && a.via === "station" && !a.seen))
      return update(address, hash, () => ({ status: "delayed", why: a.seen ? undefined : paid ? HAS_ETH : REPRICE }))
    if (!paid && (a.via !== "station" || shown.has(hash) || Date.now() < (resting.get(hash)?.until ?? 0))) return
    if (paid && (await unpaid(a, raw, funds))) return
    try {
      if (paid) await offer(address, hash, () => broadcast(raw))
      else await askStation(address, hash, raw)
      if (a.seen !== "held") update(address, hash, () => ({ status: "pending", sent: at }))
    } catch (e) {
      if (!paid) rest(hash, e)
      if (!find(address, hash)?.seen)
        update(address, hash, () => ({ status: "delayed", why: e instanceof Refused ? e.message : STATION_SILENT }))
      throw e
    }
  }).catch((e) => console.warn("Could not deliver a waiting transaction: " + message(e, "")))
}

const json = async (res: Response) =>
  (await res.json().catch(() => ({}))) as Record<string, unknown>
const text = (v: unknown) => (typeof v === "string" && v ? v : undefined)
/** The service's sentence, if this refusal has one for the user. */
const worded = async (res: Response) => {
  const body = await json(res)
  return text(body.code) && text(body.error)
}

/** The service answered, and it was not a yes, so it holds nothing. Any other failure may hide a yes. */
class Answered extends Error {}
/** It refused, in words for the user, rather than failed. */
class Refused extends Answered {}
/** Refused because the account has moved since the transaction was built. */
class Stale extends Refused {}
/** Refused because the account holds more test ETH than the transaction was priced for. */
class Richer extends Refused {}
/** Asks a sponsoring service about a signed transaction. A refusal is worded for the user to read. */
async function askSponsor(path: string, tx: Hex, held?: string) {
  const res = await api(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ tx, held }),
    signal: AbortSignal.timeout(45_000),
  }).catch(() => null)
  const body = res ? await json(res) : {}
  if (res?.ok) return body
  const code = text(body.code)
  if (code === "stale") throw new Stale("The gas station does not fund this transaction any more, so it has not gone out. Review it again.")
  if (code === "richer") throw new Richer(REPRICE)
  if (code === "sponsor-off") terms = undefined
  if (code === "network-moved") throw new Refused(text(body.error))
  const reason = refusal(code, text(body.error))
  // No answer, or one that says the transaction may be funded: like any lost answer, someone may hold it now.
  if (!res || code === "unsure") throw Error(reason)
  if (!code && res.status >= 500) throw new Answered(reason)
  throw code ? needsFunds(new Refused(reason)) : new Refused(reason)
}

/** The sponsor co-signs only after its own checks; its signature must recover to the sponsor in the deployment. */
async function cosign(signed: HegotaTx) {
  const sig = (await askSponsor("/api/sponsor", encodeHegota(signed))).signature
  if (!isHex(sig) || size(sig) !== 65) throw Error(refusal())
  const v = Number(slice(sig, 64))
  const signer = await recoverAddress({
    hash: sigHash(signed),
    signature: {
      r: slice(sig, 0, 32),
      s: slice(sig, 32, 64),
      yParity: v >= 27 ? v - 27 : v,
    },
  })
  if (!isAddressEqual(signer, sponsor))
    throw Error("Invalid sponsor signature.")
  return fillSecpProof(signed, sponsor, sig)
}

const TERMS_MS = 60_000
let terms: { at: number; value: SponsorTerms } | undefined
let asking: Promise<SponsorTerms | null> | undefined
/** Qrypt's service runs on another network now, so this build is an old one. */
let outdated = false
/** `GET /api/sponsor`, read again every minute. Null while the service cannot be read, or names another sponsor. */
async function sponsorTerms() {
  if (terms && Date.now() - terms.at < TERMS_MS) return terms.value
  return (asking ??= askTerms().finally(() => (asking = undefined)))
}
async function askTerms() {
  const value = await api("/api/sponsor", { signal: AbortSignal.timeout(15_000) })
    .then((res) => (res.ok ? res.json() : null))
    .then((body: { network?: unknown } | null) => {
      if (body) outdated = typeof body.network === "string" && body.network !== networkId
      return outdated ? null : parseTerms(body)
    })
    .catch(() => null)
  const ours =
    value && isAddressEqual(value.sponsor as Address, sponsor) && isAddressEqual(value.usdc as Address, usdc.address)
  terms = ours ? { at: Date.now(), value } : undefined
  return ours ? value : null
}

/** Something a review was built on is no longer true, so waiting will not help: the user reviews again. */
class Changed extends Error {}
/** The account's nonce is past the one a move was started at. */
class Moved extends Changed {}
const ETH_ARRIVED = "Test ETH is coming in, so the network fee changed. Nothing was sent. Review again."
const ETH_ARRIVED_MAYBE = "Test ETH is coming in, so the network fee changed. Review again: only one of the two can go through."
/** The account cannot cover the network fee in its own test ETH. */
class FeeShort extends Error {}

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

/** The account exists, or holds something at its address before its first payment creates it. */
async function inUse(account: Address, tag: Hex) {
  for (let tries = 0; ; tries++) {
    const [code, wei, held] = await Promise.all([
      read<Hex>("eth_getCode", account, tag),
      read<Hex>("eth_getBalance", account, tag),
      holdings(account, tag),
    ])
    if (code !== "0x" || BigInt(wei) > 0n || held.some((h) => (h.balance ?? 0n) > 0n)) return true
    // Every account begins with test USDC, so another token that cannot be read says nothing and must not stop a restore.
    if (held.some((h) => isAddressEqual(h.address, usdc.address) && h.balance !== null)) return false
    if (tries === 3) throw Error("Could not read the accounts of this phrase. Try again in a moment.")
    await sleep(1500)
  }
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

const agreedKey = (account: Address) => profile + ".agreed." + account
/**
 * Notes the fee the user agreed to for finishing a restore, until the move to the fresh key has landed. It is good for one nonce.
 * Only one transaction can ever land there, so one yes never pays two fees, however a move ends and whether anyone saw it end.
 */
const agree = (account: Address, nonce: bigint, fee: Fee) =>
  keep(localStorage, agreedKey(account), JSON.stringify([nonce, fee.maximumFee, fee.sponsorFee ?? 0n].map(String)))
/** Stops a move that was not agreed to: it is another one, or it would cost more or another currency. */
function withinAgreed(account: Address, nonce: bigint, now: Review): Review {
  const stored = localStorage.getItem(agreedKey(account))
  if (!stored) return now
  const [at, eth, usdc] = (JSON.parse(stored) as string[]).map(BigInt)
  const again = () => agree(account, nonce, now)
  if (nonce !== at)
    throw new FeeChanged("The last move to a fresh key did not go through, or the network has not confirmed it, and its fee may have been charged. To try again costs this. " + feeLine(now), again)
  if (now.maximumFee > eth || (now.sponsorFee ?? 0n) > usdc)
    throw new FeeChanged("The fee for the move to a fresh key has changed, and nothing was charged. " + feeLine(now), again)
  return now
}

/** One securing rotation per account at a time, however many views ask for it. */
const securingNow = new Map<Address, Promise<void>>()

/** A service limit, such as onboarding's daily count: retrying today will not help, so nothing retries it on its own. */
class Limited extends Error {}
/**
 * `POST /api/onboard`: `deploy` false grants test USDC at the address of the
 * account's first key, true creates the account there, and undefined does both.
 * A new wallet stays without code until its first payment, because the public faucet refuses addresses that have any. Idempotent. A refusal
 * comes back as the service's own sentence.
 */
async function onboard(pk: Hex, deploy: boolean | undefined) {
  const res = await api("/api/onboard", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pk, deploy }),
    signal: AbortSignal.timeout(75_000),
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
  const running = onboard(pk, false).then(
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
 * Asks onboarding again while the account has never had its test USDC, until it works or a limit says stop. Idempotent on the
 * service's side.
 */
function keepSettingUp(account: Address, pk: Hex, unfunded: boolean) {
  if (!unfunded) return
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
      api("/api/recovery", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, record, ts, auth, member }),
      })
    let res = await put()
    // A passkey that already recovers other accounts takes a new one only with a co-signature from one of them.
    if (res.status === 403) res = await put(await memberFor(passkey, id, account, message))
    if (!res.ok) throw Error((await worded(res)) ?? "Recovery upload failed. Keep your recovery phrase.")
  }
  /**
   * An account the passkey already recovers, signing `message` with its current key. The passkey opens its phrase, so any
   * of them will do; the open account is asked first because its key is at hand.
   */
  async function memberFor(passkey: PasskeyKey, id: Hex, joining: Address, message: string) {
    const res = await api("/api/recovery?id=" + id)
    const { records } = (res.ok ? await res.json() : { records: [] }) as { records: RecoveryRecord[] }
    const others = records.filter((r) => !isAddressEqual(r.account, joining))
    const open = (await store.current()).key
    const tip = await head()
    if (others.some((r) => isAddressEqual(r.account, open.account))) {
      if (isAccountCode(await read<Hex>("eth_getCode", open.account, tip.number)))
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
      const index = isAccountCode(code) ? await store.locate(entropy, path, await signerOf(r.account, tip.number)) : 0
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

  /**
   * `first`, an account at its first key, as the chain has it: on the key it holds now, due to move to a fresh one. One that
   * does not exist yet is due too when it is `taken`, since another device may hold the same key. It moves once it exists.
   */
  async function follow(first: Wallet, code: Hex, tag: Hex, taken: boolean, signer?: Promise<Hex>): Promise<Wallet> {
    if (code === "0x") return { ...first, securing: taken }
    if (!isAccountCode(code))
      throw Error("Unexpected code at an account of this phrase.")
    const pk = await (signer ?? signerOf(first.address, tag))
    const index = await store.locate(first.entropy, first.path, pk)
    if (index === null)
      throw Error(
        "Account " + (first.path + 1) + " of this phrase uses a key that is not among its first " + KEY_LIMIT + ", so Qrypt cannot restore it. Your words are right."
      )
    // At the last key there is no fresh one left. The account still opens, so its funds can move to a new phrase.
    return { ...first, index, pk, securing: index + 1 < KEY_LIMIT }
  }

  /** The slot of this device that holds an account, whoever's phrase it is of. */
  const slotOf = (account: Address) =>
    ctx.slots().find((n) => {
      const m = readMeta(n)
      return !!m && isAddressEqual(m.address, account)
    })
  /** The sweep out of `from` that can still land. */
  const sweeping = (from: Address) => history(from).find((a) => a.kind === "sweep" && unsettled(a))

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
   * Every account of a phrase in use onchain. Account 1 always opens, and so does any account below the last one that is in
   * use or already on this device, since its onboarding may have failed.
   */
  async function discover(entropy: Hex) {
    const tip = await head()
    const candidates: Wallet[] = []
    const codes: Hex[] = []
    const used: boolean[] = []
    let last = Math.max(0, ...slotsOf(phraseId(entropy)).map((n) => readMeta(n)!.path))
    for (;;) {
      const to = Math.min(MAX_ACCOUNTS, last + 1 + ACCOUNT_GAP)
      if (candidates.length >= to) break
      const more = await store.wallets(entropy, candidates.length, to)
      candidates.push(...more)
      codes.push(...(await Promise.all(more.map((w) => read<Hex>("eth_getCode", w.address, tip.number)))))
      used.push(...(await Promise.all(more.map((w) => inUse(w.address, tip.number)))))
      last = Math.max(last, used.lastIndexOf(true))
    }
    const all = candidates.slice(0, last + 1)
    // Asked for here, so that every account's key travels in one request.
    const signers = all.map((w, path) => (isAccountCode(codes[path]) ? signerOf(w.address, tip.number) : undefined))
    for (const s of signers) s?.catch(() => undefined)
    const found: Wallet[] = []
    const failed: unknown[] = []
    await pool([...all.entries()], async ([path, first]) => {
      try {
        found[path] = await follow(first, codes[path], tip.number, true, signers[path])
      } catch (e) {
        failed[path] = e
        return true
      }
    })
    // The accounts before a failed one were started earlier and have ended too, so the first problem is the one shown.
    for (const e of failed) if (e) throw e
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
      const res = await api("/api/recovery?id=" + recoveryId(passkey.credentialId))
      if (res.status === 404)
        throw Error(
          "This passkey has no Hegotá recovery. Restore with your recovery phrase instead."
        )
      if (!res.ok) throw Error((await worded(res)) ?? "Could not reach Qrypt recovery. Try again.")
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
      await store.save(await follow(wallet, code, tip.number, wallet.securing))
    },
    removal() {
      const accounts = siblings()
      const warnings = ctx.slots().flatMap((n) => {
        const from = readMeta(n)?.address
        const sweep = from && sweeping(from)
        const to = sweep?.to ?? readMove(n)?.account
        const target = to && slotOf(to)
        if (target === undefined || accounts.includes(n) === accounts.includes(target)) return []
        const sent = !!sweep?.seen
        if (accounts.includes(n))
          return [
            "The move to Account " + target + " is not finished" + (sent ? ", although it may still arrive" : "") +
              ". What has not moved stays in Account " + n + ", and only the 24 words of this wallet open it.",
          ]
        return [
          sent
            ? "Everything in Account " + n + " is being moved into this wallet, and that can still arrive after you remove it. Then only the 24 words of this wallet open it. Keep them."
            : "The move from Account " + n + " into this wallet stops here. Nothing has moved, and nothing will.",
        ]
      })
      return { accounts, warnings }
    },
    /**
     * Waits for a send in another tab, then ends every move into the accounts that go: a sweep nobody holds is forgotten, and
     * one that may be out loses its bytes, so this device never offers it again. It stays listed, and the next transaction
     * of the account it would empty replaces it.
     */
    async remove(agreed) {
      const accounts: Address[] = []
      await exclusive(async () => {
        if (this.removal!().warnings.some((w) => !agreed.includes(w)))
          throw Error("A move of this wallet went on in another tab meanwhile. Read what it says now before you remove it.")
        const going = siblings()
        accounts.push(...going.flatMap((n) => readMeta(n)?.address ?? []))
        // First, since a page that closes halfway must not leave a site connected to a wallet that is gone.
        await forgetSites(accounts)
        const goes = (a?: Address) => !!a && accounts.some((g) => isAddressEqual(g, a))
        for (const n of ctx.slots().filter((n) => !going.includes(n))) {
          if (goes(readMove(n)?.account)) clearMove(n)
          const from = readMeta(n)?.address
          if (!from) continue
          write(
            from,
            history(from).flatMap((a) => {
              if (a.kind !== "sweep" || !unsettled(a) || !goes(a.to)) return [a]
              return a.seen ? [{ ...a, status: "delayed" as const, raw: undefined }] : []
            })
          )
        }
        for (const n of going) {
          await ctx.vaultAt(n).keyStore.clear()
          removeSlot(n)
        }
        for (const a of accounts) localStorage.removeItem(journal(a))
      })
      await vault.lock()
      return accounts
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
      if (!(await inUse(previous, tip.number)))
        throw Error("Account " + path + " of this phrase is still being set up. Open it and finish that first.")
      // It may exist already, on a key another device moved it to.
      const next = await follow(
        account,
        await read<Hex>("eth_getCode", account.address, tip.number),
        tip.number,
        await inUse(account.address, tip.number)
      )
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
      local(display(key.account, key.pk), securing)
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
      // The move landed, perhaps in a tab that has closed since.
      if (!securing) localStorage.removeItem(agreedKey(key.account))
      // Only a fee the account cannot pay itself needs the sponsor's terms, so `plan` waits for them there and nothing else does.
      let live: SponsorTerms | null = null
      const termsRead = sponsorTerms().then((t) => void (live = t))
      const authorize = async (message: string) => {
        const tag = (await head()).number
        if (state.active) holds(key, await signerOf(key.account, tag))
        return { pk: key.pk, signature: await store.signDigest(key, authMessage40(message)) }
      }
      const usdcHeld = state.holdings.find((h) => isAddressEqual(h.address, usdc.address))?.balance
      const unfunded =
        usdcHeld === 0n && (!state.active || (state.nonce <= 1n && state.funds === 0n))
      if (key.index === 0) keepSettingUp(key.account, key.pk, unfunded)
      const setupState = setups.get(key.account)
      /** It can pay: it exists, or it holds something and is created before its first transaction. */
      const ready = state.active || state.funds > 0n || (usdcHeld ?? 0n) > 0n
      const setup: View["setup"] = ready
        ? null
        : {
            running: !!setupState?.running,
            error: setupState?.error,
            retry: () => setUp(key.account, key.pk),
          }

      void nudge(key.account, state.funds, state.nonce, state.block)
      // The nonce is the chain's, so sending again while an earlier transaction is delayed reuses its nonce and replaces it.
      const plain = () => ({ maxFeePerGas: state.base * 2n + TIP_WEI, priorityFeePerGas: TIP_WEI })
      function priced<T extends { tx: HegotaTx }>(at: (fees: Fees) => T) {
        const tried = history(key.account).flatMap((a) =>
          a.nonce === String(state.nonce) && a.maxFee && a.price && a.tip
            ? [{ ...a, maxFee: BigInt(a.maxFee), fees: { maxFeePerGas: BigInt(a.price), priorityFeePerGas: BigInt(a.tip) } }]
            : []
        )
        // The same transaction as one nobody is known to hold, at its own price: then its signed bytes serve again.
        for (const { hash, raw, status, seen, fees } of tried)
          if (raw && seen !== "held" && status === "delayed" && fees.maxFeePerGas >= state.base + fees.priorityFeePerGas) {
            const again = at(fees)
            if (txHash(again.tx) === hash) return { ...again, fees }
          }
        // Only what a node or the station holds has to be outbid.
        const held = tried.filter((a) => a.seen === "held").map((a) => ({ maxFee: a.maxFee, ...a.fees }))
        return outbid(at, { ...plain(), maxFeePerGas: plain().maxFeePerGas + OWN_WEI }, held)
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
      type Planned = BuiltV3 & { payer: FeePayer; spend: Spend; fees: Fees; block: number }
      type Maker = (payer: FeePayer, now: AccountState) => Planned
      const paymentOf = (payer: FeePayer, now: AccountState): PaymentV3 => {
        if (payer === "self" || !live) return { kind: "self" }
        const to = { sponsor, usdc: usdc.address, usdcPerEth: live.usdcPerEth }
        return payer === "sponsor"
          ? { kind: "sponsor", ...to }
          : { kind: "station", ...to, balance: now.funds, topUpFeeWei: live.topUpFeeWei }
      }
      const base = (now: AccountState, fees: Fees, extraProofs?: Hex[]) => ({
        chainId: hegota.chainId,
        account: key.account,
        publicKey: key.pk,
        nonce: now.nonce,
        fees,
        extraProofs,
      })
      const callsMaker =
        (calls: CallV3[], spend: Spend, atomic?: boolean, extraProofs?: Hex[]): Maker =>
        (payer, now) => {
          const built = priced((fees) =>
            buildV3({ ...base(now, fees, extraProofs), calls, atomic, payment: paymentOf(payer, now) })
          )
          return { ...built, payer, spend, block: now.block }
        }
      function afford(now: AccountState, p: Planned) {
        const cap = p.payer === "self" || !live ? SPONSOR_MAX_FEE_WEI : live.maxFeeWei
        if (p.tx.maxFee > cap)
          throw Error("Network fees are unusually high. Try again later.")
        if (p.payer === "station" && p.tx.maxFee * 2n > maxGas(p.tx) * plain().maxFeePerGas * 3n) throw needsFunds(Error(TOO_DEAR))
        for (const t of p.spend.tokens ?? [])
          if (balance(now, t.asset) < t.value)
            throw Error(
              "Not enough test " + t.asset.symbol + " for this amount."
            )
        if (now.funds < p.spend.eth)
          throw Error("Not enough test ETH for this amount.")
        if (p.payer === "self" && now.funds < p.spend.eth + p.tx.maxFee)
          throw new FeeShort("Not enough test ETH for the network fee.")
        const fromUsdc = (p.spend.tokens ?? [])
          .filter((t) => isAddressEqual(t.asset.address, usdc.address))
          .reduce((sum, t) => sum + t.value, 0n)
        if (p.payer !== "self" && balance(now, usdc) < p.repay + fromUsdc)
          throw needsFunds(Error("Add test ETH or test USDC to cover the network fee."))
      }
      /**
       * The account's own test ETH first. When that falls short, whichever sponsorship the service runs, repaid in test USDC.
       */
      async function plan(make: Maker, now: AccountState): Promise<Planned> {
        const paidBy = (payer: FeePayer) => {
          const p = make(payer, now)
          afford(now, p)
          return p
        }
        try {
          return paidBy("self")
        } catch (e) {
          if (!(e instanceof FeeShort)) throw e
          await termsRead
          if (live?.mode === "station") return paidBy("station")
          if (live?.mode === "pay") return paidBy("sponsor")
          throw needsFunds(Error(live ? SPONSOR_OFF : refusal() + TO_SEND_NOW, { cause: e }))
        }
      }
      /**
       * A payment that was held up can land by itself before the user sends it again. A new review builds on the next nonce,
       * so both would go through. The same one again therefore stops once, and says what happened to the first.
       */
      function assertOnce(kind: Activity["kind"], label: string, to?: Address) {
        // A rotation or a signature does nothing twice, and different signatures share a label.
        if (kind === "rotate" || kind === "sign") return
        const same = history(key.account).filter((a) => a.late && a.kind === kind && a.label === label && a.to === to)
        if (same.some((a) => unsettled(a) && BigInt(a.nonce ?? 0) < state.nonce))
          throw new Changed("The network has moved past your earlier transaction (" + label + "), and the wallet is checking whether it went through. Try again in a minute.")
        const arrived = same.find((a) => a.status === "included")
        if (!arrived) return
        write(key.account, history(key.account).map((a) => (a.hash === arrived.hash ? { ...a, late: false } : a)))
        throw new Changed("Your earlier transaction (" + label + ") has gone through after all, so nothing more was sent. To send it a second time, review it again.")
      }
      async function review(
        intent: Review["intent"],
        make: Maker,
        opts: {
          next?: Key
          label: string
          to?: Address
          deadline?: bigint
          /** Throws when the user has since taken the ground from under it. */
          still?: () => void
        }
      ) {
        if (!ready)
          throw Error("Your account is still being set up. Try again in a moment.")
        if (securing && !opts.next)
          throw Error(
            state.active
              ? "Your wallet is moving to a fresh key. Try again in a moment."
              : "Finish restoring this wallet first."
          )
        assertIdle(key.account)
        assertOnce(intent.kind, opts.label, opts.to)
        const planned = await plan(make, state)
        const fresh = async () => {
          const now = await accountState(key.account, await head())
          holds(key, now.signer)
          opts.still?.()
          if (
            opts.deadline !== undefined &&
            BigInt(Math.floor(Date.now() / 1000)) + 30n >= opts.deadline
          )
            throw new Changed("Quote expired. Review the swap again.")
          assertIdle(key.account)
          if (
            now.nonce !== state.nonce ||
            !now.active ||
            now.base + planned.fees.priorityFeePerGas > planned.fees.maxFeePerGas
          )
            throw new Changed("Account or fees changed. Review again.")
          return now
        }
        /** The same intent for what the account holds now. It never costs more test USDC, more test ETH or a higher fee than reviewed. */
        const replan = async (now: AccountState) => {
          const p = await plan(make, now)
          // Test ETH that has come in since must not pay a fee that was reviewed in test USDC.
          const own = (x: Planned) => (x.payer === "sponsor" ? 0n : x.tx.maxFee - x.topUp)
          if (p.repay > planned.repay || p.tx.maxFee > planned.tx.maxFee || own(p) > own(planned))
            throw new Changed("The network fee changed. Review again.")
          return p
        }
        const unlocked = async () => {
          if (
            (await vault.state()) !== "unlocked" ||
            (await store.current()).key.pk !== key.pk
          )
            throw Error("Unlock and review again.")
        }
        /** Recorded before anyone else sees the bytes: from then on they can land without this page. */
        function record(signed: HegotaTx, p: Planned) {
          const attempt = {
            hash: txHash(signed),
            raw: encodeHegota(signed),
            nonce: String(signed.nonce),
            status: "pending" as const,
            kind: intent.kind,
            label: opts.label,
            to: opts.to,
            next: opts.next?.pk,
            frames: p.tx.frames.length,
            payer: p.payer === "sponsor" ? sponsor : key.account,
            via: p.payer,
            fee: p.payer === "self" ? undefined : amount(p.repay, usdc),
            sent: p.block,
            topUp: p.payer === "station" ? String(p.topUp) : undefined,
            maxFee: String(signed.maxFee),
            price: String(p.fees.maxFeePerGas),
            tip: String(p.fees.priorityFeePerGas),
          }
          // What nobody holds cannot land, so this one takes its place.
          const rest = history(key.account).filter((a) => a.nonce !== attempt.nonce || !unsettled(a) || a.seen)
          write(key.account, [attempt, ...rest])
          return attempt
        }
        /** The attempt that holds exactly this transaction, signed and waiting. */
        function waiting(p: Planned) {
          const a = find(key.account, txHash(p.tx))
          if (!a?.raw || a.status !== "delayed") return
          update(key.account, a.hash, () => ({ status: "pending", sent: p.block, topUp: p.payer === "station" ? String(p.topUp) : undefined, why: undefined }))
          return { ...a, raw: a.raw }
        }
        async function send() {
          const at = await fresh()
          const p = await replan(at)
          await unlocked()
          let attempt = waiting(p)
          if (!attempt) {
            let signed = await store.sign(key, p.tx, opts.next)
            const now = await fresh()
            afford(now, p)
            // The station pays only what is missing, so test ETH that came in while this was signed would pay the fee twice.
            if (p.payer === "station" && now.funds > at.funds)
              throw new Changed(ETH_ARRIVED)
            if (p.payer === "sponsor") signed = await cosign(signed)
            await unlocked()
            attempt = record(signed, p)
          }
          if (p.payer === "station") await fund(key.account, attempt)
          await deliver(key.account, attempt)
          return attempt.hash
        }
        async function approve() {
          await unlocked()
          const created = await exist(key.account, key.pk, "Nothing was sent.")
          if (created) await everywhere()
          try {
            return await send()
          } catch (e) {
            if (!(e instanceof Stale)) throw e
          }
          // The service and this wallet read the chain through different nodes: give the slower one a moment. If the nonce
          // moved, `fresh` stops here, because the earlier transaction that moved it may be this same payment.
          await sleep(4000)
          return send().catch((e) => {
            throw e instanceof Stale ? new Changed("Account or fees changed. Review again.") : e
          })
        }
        return {
          intent,
          maximumFee: planned.payer === "sponsor" ? 0n : planned.tx.maxFee - planned.topUp,
          sponsorFee: planned.payer === "self" ? undefined : planned.repay,
          payer: planned.payer,
          approve: () => exclusive(approve),
        } satisfies Review
      }
      const approval = (digest: Hex) =>
        review(
          { kind: "sign", digest },
          callsMaker([approveHashCall(digest)], { eth: 0n }),
          { label: "App signature" }
        )

      /** Everything the account holds that Qrypt knows how to move, to `to`, in one atomic batch. */
      async function sweep(to: Address, left: Replacement["left"]) {
        const heldIn = (now: AccountState): SweepAssets => ({
          eth: now.funds,
          tokens: now.holdings.map((h) => {
            if (h.balance === null)
              throw Error(
                "Could not read this account's test " + h.symbol + " balance, so nothing was moved. Try again in a moment."
              )
            return { token: h.address, amount: h.balance }
          }),
        })
        const make: Maker = (payer, now) => {
          const held = heldIn(now)
          const at = (fees: Fees) =>
            buildSweepV3({ ...base(now, fees), payment: paymentOf(payer, now) }, to, held)
          let s: ReturnType<typeof priced<ReturnType<typeof at>>>
          try {
            s = priced(at)
          } catch (e) {
            throw payer === "self" ? new FeeShort(message(e, ""), { cause: e }) : e
          }
          const spend: Spend = {
            eth: s.moved.eth,
            tokens: s.moved.tokens.map((t) => ({ asset: token(t.token), value: t.amount })),
          }
          return { tx: s.tx, repay: s.repay, topUp: s.topUp, payer, spend, fees: s.fees, block: now.block }
        }
        const planned = await plan(make, state)
        return {
          left,
          review: await review(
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
            {
              label: "Everything to your new account",
              to,
              still: () => {
                if (slotOf(to) === undefined)
                  throw new Changed("The new recovery phrase is no longer on this device, so nothing was moved. Choose a new one to start again.")
              },
            }
          ),
        }
      }
      const sweptTo = (m: Move) => (a: Attempt) =>
        a.kind === "sweep" && !!a.to && isAddressEqual(a.to, m.account)
      const unfinished = readMove(ctx.slot)
      const movingTo = unfinished ? slotOf(unfinished.account) : undefined
      if (unfinished && (movingTo === undefined || history(key.account).some((a) => a.status === "included" && sweptTo(unfinished)(a))))
        clearMove(ctx.slot)
      const move = readMove(ctx.slot)
      /** Waits, right after the account was created, for the nodes that are a block behind and do not show it yet. */
      async function everywhere() {
        let seen = 0
        for (const end = Date.now() + 45_000; Date.now() < end; await sleep(seen ? 500 : 2000)) {
          seen = (await accountState(key.account, await head())).active ? seen + 1 : 0
          if (seen === 3) return
        }
        throw Error("Your account was created, but the network does not show it everywhere yet. Nothing was sent. Try again in a moment.")
      }
      /**
       * Has the service create an account that has no code yet, `pk` being its first key, and with `grant` its test USDC too.
       * True if it did not exist before. A refusal ends with `sorry`.
       */
      async function exist(account: Address, pk: Hex, sorry: string, grant = false) {
        const live = async () => isAccountCode(await read<Hex>("eth_getCode", account, (await head()).number))
        if (await live()) return false
        let failure: unknown
        for (let tries = 0; tries < 4; tries++) {
          failure = await onboard(pk, grant ? undefined : true).then(() => null, (e) => e)
          if (failure instanceof Limited) break
          for (const end = Date.now() + 20_000; Date.now() < end && !failure; await sleep(2000))
            // Twice, since the RPC asks several nodes and one may be a block behind.
            if ((await live()) && (await live())) return true
        }
        if (!(await live())) throw Error(message(failure, "Your account is not on the network yet.") + " " + sorry)
        return true
      }
      async function moving(m: Move, slot: number, others: Replacement["left"], first?: () => Promise<void>): Promise<Replacement> {
        const { left, review: ready } = await sweep(m.account, others)
        return {
          slot,
          account: m.account,
          left,
          review: {
            ...ready,
            approve: async () => {
              await first?.()
              // It exists before anything moves to it, so a refusal by onboarding leaves everything where it is.
              await exist(m.account, m.pk, "Nothing has moved. Your new phrase is kept as Account " + slot + ", so you can continue from here later.", true)
              return ready.approve()
            },
          },
        }
      }
      /** The move to a fresh key as it would cost now, or why it cannot be paid. Any 40-byte key prices it. */
      async function moveFee(): Promise<{ fee: Fee } | { problem: string }> {
        try {
          const { calls, extraProofs } = rotationCallsV3(key.pk)
          const p = await plan(callsMaker(calls, { eth: 0n }, false, extraProofs), state)
          return { fee: { maximumFee: p.payer === "sponsor" ? 0n : p.tx.maxFee - p.topUp, sponsorFee: p.payer === "self" ? undefined : p.repay } }
        } catch (e) {
          return { problem: message(e, "The network fee could not be worked out. Try again.") }
        }
      }
      let restore: View["restore"] = null
      if (securing && !state.active && ready) {
        const quote = await moveFee()
        restore =
          "problem" in quote
            ? { problem: quote.problem }
            : {
                fee: feeLine(quote.fee),
                finish: () =>
                  exclusive(async () => {
                    if ((await vault.state()) !== "unlocked") throw Error("Unlock the wallet first.")
                    agree(key.account, state.nonce, quote.fee)
                    if (await exist(key.account, key.pk, "Nothing was sent.")) await everywhere()
                  }),
              }
      }
      return {
        account: display(key.account, key.pk),
        state: { active: ready, deployed: state.active, funds: state.funds, block: state.block, time: Number(tip.timestamp) * 1000 + ahead },
        setup,
        restore,
        outdated,
        attempt: attempt && {
          ...attempt,
          gone: attempt.kind === "sweep" && !!attempt.to && slotOf(attempt.to) === undefined,
        },
        history: history(key.account),
        holdings: state.holdings,
        transfers: () => recentTransfers(key.account, state.block),
        async payment(to, value, asset) {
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
        async mint(address, value) {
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
              await (await approval(digest)).approve()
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
        async testEth() {
          const res = await api("/api/faucet", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ account: key.account, pk: state.active ? undefined : key.pk }),
            signal: AbortSignal.timeout(40_000),
          }).catch(() => null)
          if (!res) throw Error("Could not reach Qrypt for test ETH. Try again.")
          const body = await json(res)
          if (!res.ok) throw Error(text(body.code) ? text(body.error) : "Could not send test ETH. Try again in a moment.")
        },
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
        securing: securing && state.active,
        phrase: (unlock) => store.phrase(unlock),
        rotateSoon: store.rotateSoon(key),
        async rotate() {
          if (!ready)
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
            // At one nonce only one move can ever land, so however often this prices it again, it never pays two fees.
            const { nonce } = state
            const reread = async () => {
              const now = await accountState(key.account, await head())
              if (now.nonce !== nonce) throw new Moved("Account or fees changed. Review again.")
              Object.assign(state, now)
            }
            const rotation = async () =>
              withinAgreed(
                key.account,
                state.nonce,
                await review(
                  { kind: "rotate" },
                  callsMaker(calls, { eth: 0n }, false, extraProofs),
                  { next, label: "Key " + next.index }
                )
              )
            const affordable = async () => {
              try {
                return await rotation()
              } catch (e) {
                if (e instanceof FeeChanged || !wantsFunds(e)) throw e
                // Nothing, or too little, to pay the fee with: onboarding grants test USDC, which a slow node may show late.
                const { wallet } = await store.current()
                const [first] = await store.keysAt(wallet.entropy, wallet.path, [0])
                const refused = await setUp(key.account, first.pk).then(
                  () => null,
                  (reason: unknown) => reason
                )
                for (const end = Date.now() + 30_000; ; await sleep(3000)) {
                  await reread()
                  try {
                    return await rotation()
                  } catch (again) {
                    if (again instanceof FeeChanged) throw again
                    if (refused || Date.now() > end) throw refused instanceof Error ? needsFunds(refused) : e
                  }
                }
              }
            }
            // This very rotation may already be on its way: a closed tab left it, or a node took it without saying so. Another
            // device may also have used its nonce. Only the chain can tell, so wait for it rather than send another.
            const underway = () =>
              history(key.account).find((a) => a.status === "pending" && a.next === next.pk)?.hash
            const send = async () => {
              for (let tries = 0; ; tries++)
                try {
                  return await (await affordable()).approve()
                } catch (e) {
                  const sent = underway()
                  if (sent) return sent
                  if (e instanceof Moved || !(e instanceof Outbid || e instanceof Changed) || tries === 2) throw e
                  // Test ETH came in, or fees rose, while this was signed, and nobody is there to review it again.
                  await reread()
                }
            }
            const done = await settled(key.account, underway() ?? (await send()))
            if (done.status !== "included")
              throw Error("Securing your wallet did not go through. Try again.")
            // An upstream behind the one that answered the receipt may still report the old key for a few blocks.
            const end = Date.now() + 60_000
            while ((await signerOf(key.account, (await head()).number)) !== next.pk) {
              if (Date.now() > end) break
              await sleep(3000)
            }
            await store.reconcile(key, next.pk, () => "yes")
            localStorage.removeItem(agreedKey(key.account))
          })().finally(() => securingNow.delete(key.account))
          securingNow.set(key.account, job)
          return job
        },
        async replace(phrase) {
          const entropy = toHex(phraseToEntropy(phrase))
          const mine = await store.entropy()
          if (entropy === mine)
            throw Error("That is your current recovery phrase. Choose a new one.")
          if (!ready)
            throw Error("Your account is still being set up. Try again in a moment.")
          const target = await store.wallet(entropy, 0)
          const others = await otherHoldings(key.account, state.block)
          const slot = nextSlot()
          /**
           * Nothing is stored until the user approves. Its passkey recovery comes first, when this wallet uses one, then the
           * new phrase gets its own slot, and from there the move can be continued.
           */
          const move = { account: getAddress(target.address), pk: target.pk }
          return moving(move, slot, others, async () => {
            const existing = await vault.passkey()
            if (existing)
              await putRecovery(
                await askPasskey(existing.credentialId),
                target.address,
                entropy,
                async (message) => store.signAs(entropy, 0, 0, authMessage40(message))
              )
            await store.adopt(ctx.vaultAt(slot), await store.share(), target)
            remember(slot, target)
            writeMove(ctx.slot, move)
          })
        },
        move: move && {
          slot: movingTo!,
          sent: history(key.account).some((a) => a.status === "pending" && sweptTo(move)(a)),
          resume: async () => moving(move, movingTo!, await otherHoldings(key.account, state.block)),
        },
        async checkProof() {
          await checkControl(key)
          await authorize("Qrypt Hegotá key check " + toHex(random(8)))
        },
      } satisfies View
    },
  }
}
