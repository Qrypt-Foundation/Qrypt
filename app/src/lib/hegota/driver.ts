import {
  concat,
  encodeFunctionData,
  formatEther,
  getAddress,
  hashMessage,
  isAddressEqual,
  isHex,
  keccak256,
  parseAbi,
  recoverAddress,
  sha256,
  size,
  slice,
  toHex,
  type Address,
  type Hex,
} from "viem"
import { build } from "../../../../packages/protocol/src/hegota-account"
import {
  approveHashCall,
  buildV2,
  erc20TransferCall,
  fillSponsorProof,
  identityV2,
  maxCostV2,
  paymentCall,
  rotationCalls,
  RUNTIME_V2,
  sponsorDigest,
  type BuildV2Params,
  type CallV2,
} from "../../../../packages/protocol/src/hegota-account/v2"
import { buildSponsored } from "../../../../packages/protocol/src/hegota-account/sponsor"
import { hegota } from "../../../../packages/protocol/src/hegota-network"
import {
  encodeHegota,
  hegotaHashes,
  type HegotaTx,
} from "../../../../packages/protocol/src/hegota"
import type {
  WalletDriver,
  Activity,
  Replacement,
  Review,
  View,
} from "../wallet/driver"
import type { Currency } from "../wallet/intents"
import { random, type VaultApi } from "../vault/core"
import { askPasskey, createPasskey } from "../passkey"
import { recoveryMessage, type RecoveryRecord } from "../recovery-format"
import { API_BASE } from "../site"
import { findRoute, quote as poolQuote, swapCalls } from "../swap"
import { minOut, NATIVE } from "../uniswap-v4"
import { keys, exclusive, phraseId, profile, type Key, type Wallet } from "./keys"
import { phraseToEntropy } from "./phrase"
import { readMeta, writeMeta } from "./slots"
import { read, RpcRejection } from "./rpc"
import { amount, sponsorTerms, token, uniswap, usdc } from "./assets"
import {
  accountState,
  block,
  client,
  head,
  isApproved,
  legacyState,
  otherHoldings,
  receipt,
  recentTransfers,
  signerOf,
  type AccountState,
} from "./chain"

/** 0.05 gwei. The base fee sits near 7 wei, so sponsored fees stay around 0.1 to 0.3 test USDC. */
const TIP = 50_000_000n
const FEE_CAP = 10n ** 16n
const SLOT = 97_920n
const mintCall = (asset: Address, to: Address, value: bigint): CallV2 => ({
  to: asset,
  value: 0n,
  data: encodeFunctionData({
    abi: parseAbi(["function mint(address,uint256)"]),
    functionName: "mint",
    args: [to, value],
  }),
  execution: 80_000n,
  state: 2n * SLOT,
})
const sponsored = (params: Omit<BuildV2Params, "sponsor">) => buildSponsored(params, sponsorTerms)
const recoveryId = (credentialId: string) =>
  sha256(toHex(profile + "/" + credentialId))
const display = (address: Address, pk: Hex) => ({
  address: getAddress(address),
  keyId: pk,
})

type Attempt = Activity & { frames: number; payer?: Address }
const journal = (address: Address) =>
  profile + ".activity." + getAddress(address)
function history(address: Address): Attempt[] {
  const entries = JSON.parse(localStorage.getItem(journal(address)) ?? "[]")
  return Array.isArray(entries) ? entries : []
}
function save(address: Address, entry: Attempt) {
  const rest = history(address).filter((x) => x.hash !== entry.hash)
  localStorage.setItem(
    journal(address),
    JSON.stringify([entry, ...rest].slice(0, 50))
  )
}

/** Settles the newest pending attempt from its receipt: every frame must succeed, paid by the expected payer. */
async function settle(address: Address, at: number): Promise<Attempt | null> {
  const attempt = history(address)[0] ?? null
  if (attempt?.status !== "pending") return attempt
  const r = await receipt(attempt.hash)
  if (!r || Number(r.blockNumber) > at) return attempt
  if (
    r.transactionHash !== attempt.hash ||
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
      : frames.every((f) => Number(f.status) === 1)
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
    const latest = await settle(address, Number(tip.number))
    if (latest?.hash === hash && latest.status !== "pending") return latest
    await new Promise((r) => setTimeout(r, 3000))
  }
  throw Error(
    "Still waiting for inclusion. Check Activity before trying again."
  )
}

/** Submits after the caller's checks. Rejections are final; anything else may still land, so the hash is kept. */
async function submit(
  address: Address,
  signed: HegotaTx,
  entry: Omit<Attempt, "hash" | "status">
) {
  const hash = hegotaHashes(signed).txHash
  const attempt: Attempt = { ...entry, hash, status: "pending" }
  save(address, attempt)
  try {
    const result = await read<Hex>(
      "eth_sendRawTransaction",
      encodeHegota(signed)
    )
    if (result !== hash) throw Error("Unexpected transaction hash.")
  } catch (e) {
    if (e instanceof RpcRejection) {
      save(address, { ...attempt, status: "rejected" })
      throw Error(
        "The network rejected this transaction. Refresh and review it again.",
        { cause: e }
      )
    }
    throw Error("Submission uncertain. Check Activity before trying again.", {
      cause: e,
    })
  }
  return hash
}

/** The sponsor co-signs only after its own checks; its signature must recover to the sponsor in the deployment. */
async function cosign(signed: HegotaTx) {
  const res = await fetch(API_BASE + "/api/sponsor", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ tx: encodeHegota(signed) }),
  })
  const body = (await res.json().catch(() => ({}))) as {
    signature?: unknown
    error?: string
  }
  const sig = body.signature
  if (!res.ok || !isHex(sig) || size(sig) !== 65)
    throw Error(
      body.error
        ? "The gas sponsor declined (" + body.error + ")."
        : "The gas sponsor is unavailable. Try again."
    )
  const v = Number(slice(sig, 64))
  const signer = await recoverAddress({
    hash: sponsorDigest(signed),
    signature: {
      r: slice(sig, 0, 32),
      s: slice(sig, 32, 64),
      yParity: v >= 27 ? v - 27 : v,
    },
  })
  if (!isAddressEqual(signer, sponsorTerms.sponsor))
    throw Error("Invalid sponsor signature.")
  return fillSponsorProof(signed, sig)
}

/** A key controls its account: the onchain key hash, or the counterfactual address while undeployed. */
async function checkControl(key: Key) {
  const tip = await head()
  const code = await read<Hex>("eth_getCode", key.account, tip.number)
  if (code === RUNTIME_V2) {
    if ((await signerOf(key.account, tip.number)) !== keccak256(key.pk))
      throw Error(
        "This key no longer controls the account. Restore your recovery phrase."
      )
  } else if (code !== "0x" || identityV2(key.pk).address !== key.account)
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

/** One securing rotation per account at a time, however many views ask for it. */
const securingNow = new Map<Address, Promise<void>>()

/** Test USDC and a deployed account, so the first payment can pay its fee in USDC. Best effort. */
const onboard = (pk: Hex) =>
  void fetch(API_BASE + "/api/onboard", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pk }),
  }).catch(() => undefined)

export function hegotaDriver(vault: VaultApi, ctx: Slots): WalletDriver {
  const store = keys(vault)
  const remember = (slot: number, w: Wallet) =>
    writeMeta(slot, { phrase: phraseId(w.entropy), path: w.path })
  const nextSlot = () => Math.max(ctx.slot, ...ctx.slots()) + 1

  /** Every account of a phrase that exists onchain, each with the index of the key it holds now. */
  async function discover(entropy: Hex) {
    const found: Wallet[] = []
    for (let path = 0; path < MAX_ACCOUNTS; path++) {
      const first = await store.wallet(entropy, path)
      const tip = await head()
      const code = await read<Hex>("eth_getCode", first.address, tip.number)
      if (code === "0x") {
        // The phrase may never have made a payment. Account 1 still opens.
        if (path === 0) found.push(first)
        break
      }
      if (code !== RUNTIME_V2)
        throw Error("Unexpected code at an account of this phrase.")
      const hash = await signerOf(first.address, tip.number)
      const index = await store.locate(entropy, path, hash)
      if (index === null)
        throw Error(
          "Account " + (path + 1) + " of this phrase holds a key this wallet cannot find."
        )
      found.push({ ...first, index, securing: true })
    }
    return found
  }

  /** Opens every account of the phrases: the first here, the rest in new slots under the same unlock. */
  async function openPhrases(
    entropies: Hex[],
    protection: Parameters<VaultApi["create"]>[0]
  ) {
    const wallets: Wallet[] = []
    for (const entropy of entropies) wallets.push(...(await discover(entropy)))
    const [first, ...rest] = wallets
    await store.install(first, protection)
    remember(ctx.slot, first)
    if (rest.length) {
      const shared = await store.share()
      for (const w of rest) {
        const slot = nextSlot()
        await store.adopt(ctx.vaultAt(slot), shared, w)
        remember(slot, w)
      }
    }
  }

  return {
    vault,
    network: hegota,
    signature: "leanSPHINCS",
    async create(phrase, protection) {
      const wallet = await store.wallet(toHex(phraseToEntropy(phrase)), 0)
      const key = await store.install(wallet, protection)
      remember(ctx.slot, wallet)
      onboard(key.pk)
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
      await openPhrases([...phrases], { passkey })
    },
    async restore(phrase, protection) {
      await openPhrases([toHex(phraseToEntropy(phrase))], protection)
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
      const next = await store.wallet(wallet.entropy, path)
      const [first] = await store.keysAt(wallet.entropy, path, [0])
      const slot = nextSlot()
      await store.adopt(ctx.vaultAt(slot), await store.share(), next)
      remember(slot, next)
      onboard(first.pk)
      return slot
    },
    async refresh(local) {
      const current = await store.current()
      let key = current.key
      let securing = current.wallet.securing
      local(display(key.account, key.pk))
      const tip = await head()
      const state = await accountState(key.account, tip)
      if (state.keyHash) {
        const followed = await store.reconcile(key, state.keyHash)
        key = followed.key
        securing = followed.securing
      } else if (identityV2(key.pk).address !== key.account)
        throw Error("This key does not match the account.")
      // Unreadable or odd first-release state never blocks the upgraded account.
      const old =
        key.legacy &&
        (await legacyState(key.legacy.address, key.legacy.runtime, tip).catch(
          () => undefined
        ))
      const authorize = async (message: string) => ({
        pk: key.pk,
        signature: await store.signDigest(key, hashMessage(message)),
      })
      const price = state.base * 2n + TIP

      // The key's first-release account still holds test ETH: show it until the ETH moves.
      if (key.legacy && old) {
        const v1 = key.legacy
        const legacyPayment = (
          to: Address,
          value: bigint,
          move: boolean
        ): Review => {
          const params = {
            pk: key.pk,
            chainId: hegota.chainId,
            nonce: old.nonce,
            active: old.active,
            to,
          }
          const fee = (v: bigint) =>
            build({
              ...params,
              value: v,
              maxFeePerGas: price,
              priorityFeePerGas: TIP,
            }).maxFee
          if (move) value = old.funds - fee(old.funds)
          if (
            value <= 0n ||
            isAddressEqual(to, v1.address) ||
            BigInt(to) === 0n
          )
            throw Error(
              "Choose another recipient and a positive test ETH amount."
            )
          const tx = build({
            ...params,
            value,
            maxFeePerGas: price,
            priorityFeePerGas: TIP,
          })
          if (tx.maxFee > FEE_CAP || value + tx.maxFee > old.funds)
            throw Error("Not enough test ETH for the amount and network fee.")
          return {
            intent: move
              ? { kind: "move", to, value }
              : { kind: "send", to, value },
            maximumFee: tx.maxFee,
            activates: !old.active,
            approve: () =>
              exclusive(async () => {
                const check = async () => {
                  const now = await legacyState(
                    v1.address,
                    v1.runtime,
                    await head()
                  )
                  if (
                    history(v1.address)[0]?.status === "pending" ||
                    now.nonce !== tx.nonce ||
                    now.active !== old.active ||
                    now.funds < value + tx.maxFee ||
                    now.base + TIP > price
                  )
                    throw Error("Account or fees changed. Review again.")
                }
                await check()
                const signed = await store.sign(key, tx)
                await check()
                if (
                  (await vault.state()) !== "unlocked" ||
                  (await store.current()).key.pk !== key.pk
                )
                  throw Error("Unlock and review again.")
                return submit(v1.address, signed, {
                  kind: move ? "move" : "send",
                  to,
                  label: amount(value),
                  frames: tx.frames.length,
                  payer: v1.address,
                })
              }),
          }
        }
        // Worth moving only when the ETH covers the fee twice over; refunds leave dust behind.
        const moveFee = build({
          pk: key.pk,
          chainId: hegota.chainId,
          nonce: old.nonce,
          active: old.active,
          to: key.account,
          value: 1n,
          maxFeePerGas: price,
          priorityFeePerGas: TIP,
        }).maxFee
        if (old.funds >= 2n * moveFee) {
          const attempt = await settle(v1.address, old.block)
          const legacyOnly = () => {
            throw Error("Move your test ETH to your upgraded account first.")
          }
          return {
            account: display(v1.address, key.pk),
            state: { active: old.active, funds: old.funds, block: old.block },
            attempt,
            history: history(v1.address),
            holdings: [],
            transfers: () => recentTransfers(v1.address, old.block),
            legacy: {
              upgraded: getAddress(key.account),
              move: () => legacyPayment(key.account, 0n, true),
            },
            payment(to, value, asset, sponsored) {
              if (asset || sponsored) return legacyOnly()
              return legacyPayment(to, value, false)
            },
            swap: async () => legacyOnly(),
            mint: legacyOnly,
            approval: async () => legacyOnly(),
            signMessage: async () => legacyOnly(),
            securing: false,
            secure: async () => legacyOnly(),
            rotate: async () => legacyOnly(),
            replace: async () => legacyOnly(),
            phrase: () => store.phrase(),
            saveRecovery: async () => legacyOnly(),
            authorize,
            async checkProof() {
              await authorize("Qrypt Hegotá key check")
            },
          } satisfies View
        }
      }

      const attempt = await settle(key.account, state.block)
      if (key.legacy)
        await settle(key.legacy.address, state.block).catch(() => undefined)
      const earlier = key.legacy ? history(key.legacy.address) : []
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
      const paramsFor = (calls: CallV2[], extraProofs?: Hex[]) => ({
        pk: key.pk,
        account: key.account,
        chainId: hegota.chainId,
        nonce: state.nonce,
        active: state.active,
        calls,
        maxFeePerGas: price,
        priorityFeePerGas: TIP,
        extraProofs,
      })
      /** Pays the fee in test ETH when the account can, otherwise through the sponsor in test USDC. */
      function plan(
        calls: CallV2[],
        spend: Spend,
        forceSponsor = false,
        extraProofs?: Hex[]
      ) {
        const params = paramsFor(calls, extraProofs)
        const own = buildV2(params)
        const selfPaid = !forceSponsor && maxCostV2(own).account <= state.funds
        const { tx, repay: sponsorFee } = selfPaid
          ? { tx: own, repay: undefined }
          : sponsored(params)
        if (tx.maxFee > FEE_CAP)
          throw Error("Network fees are unusually high. Try again later.")
        const afford = (now: AccountState) => {
          if (
            now.funds <
            spend.eth + (sponsorFee === undefined ? tx.maxFee : 0n)
          )
            throw Error(
              sponsorFee === undefined || spend.eth
                ? "Not enough test ETH for the amount and network fee."
                : "Not enough test ETH for this amount."
            )
          for (const t of spend.tokens ?? [])
            if (balance(now, t.asset) < t.value)
              throw Error(
                "Not enough test " + t.asset.symbol + " for this amount."
              )
          const fromUsdc = (spend.tokens ?? [])
            .filter((t) => isAddressEqual(t.asset.address, usdc.address))
            .reduce((sum, t) => sum + t.value, 0n)
          if (
            sponsorFee !== undefined &&
            balance(now, usdc) < sponsorFee + fromUsdc
          )
            throw Error("Add test ETH or test USDC to cover the network fee.")
        }
        afford(state)
        return { tx, sponsorFee, afford }
      }
      function review(
        intent: Review["intent"],
        calls: CallV2[],
        spend: Spend,
        opts: {
          sponsored?: boolean
          next?: Key
          label: string
          to?: Address
          deadline?: bigint
        }
      ) {
        if (securing && !opts.next)
          throw Error(
            "Your wallet is moving to a fresh key. Try again in a moment."
          )
        const rotation = opts.next ? rotationCalls(opts.next.pk) : undefined
        const { tx, sponsorFee, afford } = plan(
          rotation?.calls ?? calls,
          spend,
          opts.sponsored,
          rotation?.extraProofs
        )
        return {
          intent,
          activates: !state.active,
          maximumFee: tx.maxFee,
          sponsorFee,
          approve: () =>
            exclusive(async () => {
              const check = async () => {
                const now = await accountState(key.account, await head())
                if (
                  opts.deadline !== undefined &&
                  BigInt(Math.floor(Date.now() / 1000)) + 30n >= opts.deadline
                )
                  throw Error("Quote expired. Review the swap again.")
                if (
                  history(key.account)[0]?.status === "pending" ||
                  now.nonce !== tx.nonce ||
                  now.active !== state.active ||
                  now.keyHash !== state.keyHash ||
                  now.base + TIP > price
                )
                  throw Error("Account or fees changed. Review again.")
                afford(now)
              }
              await check()
              let signed = await store.sign(key, tx, opts.next)
              await check()
              if (
                (await vault.state()) !== "unlocked" ||
                (await store.current()).key.pk !== key.pk
              )
                throw Error("Unlock and review again.")
              if (sponsorFee !== undefined) signed = await cosign(signed)
              return submit(key.account, signed, {
                kind: intent.kind,
                label: opts.label,
                to: opts.to,
                frames: tx.frames.length,
                payer:
                  sponsorFee === undefined ? key.account : sponsorTerms.sponsor,
                fee:
                  sponsorFee === undefined
                    ? undefined
                    : amount(sponsorFee, usdc),
              })
            }),
        } satisfies Review
      }
      const approval = (digest: Hex) =>
        review(
          { kind: "sign", digest },
          [approveHashCall(digest)],
          { eth: 0n },
          { label: "App signature" }
        )

      /** Everything the account holds that Qrypt knows how to move, to `to`, in one atomic batch the sponsor pays for. */
      function sweep(to: Address, left: Replacement["left"]) {
        const held = state.holdings.flatMap((h) =>
          h.balance && h.balance > 0n
            ? [{ asset: h as Currency, value: h.balance }]
            : []
        )
        const batch = (eth: bigint, moves: typeof held) => {
          const calls = [
            ...moves
              .filter((m) => m.value > 0n)
              .map((m) => erc20TransferCall(m.asset.address, to, m.value)),
            ...(eth > 0n ? [paymentCall(to, eth)] : []),
          ]
          return calls.map((c, i) => ({
            ...c,
            batchWithNext: i < calls.length - 1,
          }))
        }
        const usdcHeld =
          held.find((m) => isAddressEqual(m.asset.address, usdc.address))
            ?.value ?? 0n
        // The sponsor's repay comes out of the USDC, so the amount moved is what is left once the repay is known.
        let moves = held
        let eth = state.funds
        let paidBySponsor = true
        let repay = 0n
        for (let i = 0; i < 4; i++) {
          const calls = batch(eth, moves)
          if (!calls.length) throw Error("There is nothing to move yet.")
          const { repay: needed } = sponsored(paramsFor(calls))
          if (needed === repay && i) break
          repay = needed
          if (repay >= usdcHeld) {
            paidBySponsor = false
            break
          }
          moves = held.map((m) =>
            isAddressEqual(m.asset.address, usdc.address)
              ? { ...m, value: m.value - repay }
              : m
          )
        }
        if (!paidBySponsor) {
          // Too little test USDC for the sponsor. The account pays in test ETH if it can.
          moves = held
          const fee = buildV2(paramsFor(batch(0n, moves))).maxFee
          eth = state.funds - fee
          if (eth <= 0n)
            throw Error("Add test ETH or test USDC to cover the network fee.")
        }
        const calls = batch(eth, moves)
        const tokensMoved = moves.filter((m) => m.value > 0n)
        return {
          left,
          review: review(
            {
              kind: "sweep",
              to,
              eth,
              tokens: tokensMoved.map((m) => ({
                token: m.asset,
                value: m.value,
              })),
              left,
            },
            calls,
            { eth, tokens: tokensMoved },
            {
              sponsored: paidBySponsor || undefined,
              label: "Everything to your new account",
              to,
            }
          ),
        }
      }
      return {
        account: display(key.account, key.pk),
        state: { active: state.active, funds: state.funds, block: state.block },
        attempt,
        history: [...history(key.account), ...earlier],
        holdings: state.holdings,
        transfers: () => recentTransfers(key.account, state.block),
        payment(to, value, asset, sponsored) {
          if (
            value <= 0n ||
            isAddressEqual(to, key.account) ||
            BigInt(to) === 0n
          )
            throw Error("Choose another recipient and a positive amount.")
          const t = asset ? token(asset) : undefined
          return review(
            { kind: "send", to, value, token: t, sponsored },
            [
              t
                ? erc20TransferCall(t.address, to, value)
                : paymentCall(to, value),
            ],
            t ? { eth: 0n, tokens: [{ asset: t, value }] } : { eth: value },
            { sponsored, label: amount(value, t), to }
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
          const calls = raw.map((c, i): CallV2 => ({
            to: c.to,
            value: c.value ?? 0n,
            data: c.data ?? "0x",
            execution: c.gas?.execution ?? 120_000n,
            state: SLOT * (i === raw.length - 1 ? 4n : 2n),
            batchWithNext: i < raw.length - 1,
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
            calls,
            input
              ? { eth: 0n, tokens: [{ asset: input, value }] }
              : { eth: value },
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
            [mintCall(t.address, key.account, value)],
            { eth: 0n },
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
          return concat([key.pk, await store.signDigest(key, digest)])
        },
        authorize,
        async saveRecovery() {
          const existing = await vault.passkey()
          const created = existing
            ? null
            : await createPasskey("Qrypt " + key.account.slice(0, 10))
          const passkey = existing
            ? await askPasskey(existing.credentialId)
            : created?.ok
              ? created.key
              : null
          if (!passkey)
            throw Error("This passkey cannot encrypt a recovery phrase.")
          const sealed = await store.wrapRecovery(passkey.kek)
          const record: RecoveryRecord = {
            v: 2,
            account: getAddress(key.account),
            ...sealed,
            prfSalt: passkey.prfSalt,
          }
          const id = recoveryId(passkey.credentialId)
          const ts = Date.now()
          const res = await fetch(API_BASE + "/api/recovery", {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              id,
              record,
              ts,
              auth: await authorize(recoveryMessage(id, record, ts)),
            }),
          })
          if (!res.ok)
            throw Error("Recovery upload failed. Keep your recovery phrase.")
          if (!existing) await vault.addPasskey(passkey)
        },
        securing,
        phrase: () => store.phrase(),
        async rotate() {
          if (!state.active)
            throw Error("Send your first payment before rotating the key.")
          const next = await store.next(key)
          return review(
            { kind: "rotate" },
            [],
            { eth: 0n },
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
            const hash = await review(
              { kind: "rotate" },
              [],
              { eth: 0n },
              { next, label: "Key " + next.index }
            ).approve()
            const done = await settled(key.account, hash)
            if (done.status !== "included")
              throw Error("Securing your wallet did not go through. Try again.")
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
            throw Error("Send your first payment before replacing the phrase.")
          const target = await store.wallet(entropy, 0)
          const [first] = await store.keysAt(entropy, 0, [0])
          const others = await otherHoldings(key.account, state.block)
          const result = sweep(getAddress(target.address), others)
          // The new phrase is stored here before any funds move to its address.
          const slot = nextSlot()
          await store.adopt(ctx.vaultAt(slot), await store.share(), target)
          remember(slot, target)
          onboard(first.pk)
          return {
            slot,
            account: getAddress(target.address),
            ...result,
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
