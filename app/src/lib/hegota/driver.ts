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
import type { WalletDriver, Activity, Review, View } from "../wallet/driver"
import type { Currency } from "../wallet/intents"
import { random, type VaultApi } from "../vault/core"
import { askPasskey, createPasskey } from "../passkey"
import { recoveryMessage, type RecoveryRecord } from "../recovery-format"
import { API_BASE } from "../site"
import { findRoute, quote as poolQuote, swapCalls } from "../swap"
import { minOut, NATIVE } from "../uniswap-v4"
import { keys, exclusive, profile, type Key } from "./keys"
import { read, RpcRejection } from "./rpc"
import { amount, sponsorTerms, token, uniswap, usdc } from "./assets"
import {
  accountState,
  block,
  client,
  head,
  isApproved,
  legacyState,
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
        "This key no longer controls the account. Restore your newest backup."
      )
  } else if (code !== "0x" || identityV2(key.pk).address !== key.account)
    throw Error("This key does not match the account.")
}

export function hegotaDriver(vault: VaultApi): WalletDriver {
  const store = keys(vault)
  return {
    vault,
    network: hegota,
    signature: "leanSPHINCS",
    async create(protection) {
      const key = await store.install(store.fresh(), undefined, protection)
      // Best effort: test USDC and a deployed account, so the first payment can pay its fee in USDC.
      void fetch(API_BASE + "/api/onboard", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pk: key.pk }),
      }).catch(() => undefined)
    },
    async recover() {
      const passkey = await askPasskey()
      const res = await fetch(
        API_BASE + "/api/recovery?id=" + recoveryId(passkey.credentialId)
      )
      if (res.status === 404)
        throw Error(
          "This passkey has no Hegotá recovery. Restore from a backup file instead."
        )
      if (!res.ok) throw Error("Could not reach Qrypt recovery. Try again.")
      const { record } = (await res.json()) as { record: RecoveryRecord }
      const { seed, key } = await store.openRecovery(passkey.kek, record)
      if (key.account !== record.account.toLowerCase())
        throw Error("Recovery identity mismatch.")
      await checkControl(key)
      await store.install(seed, key.account, { passkey })
    },
    async restore(file, password, protection) {
      const { seed, key } = await store.unpack(file, password)
      await checkControl(key)
      await store.install(seed, key.account, protection)
    },
    backup: store.backup,
    async verifyBackup(file, password, target) {
      const { key } = await store.unpack(file, password)
      const address = target.address.toLowerCase()
      if (
        key.pk !== target.keyId ||
        (key.account !== address && key.legacy?.address !== address)
      )
        throw Error("Backup belongs to another account.")
    },
    async refresh(local) {
      let key = await store.current()
      local(display(key.account, key.pk))
      const tip = await head()
      const state = await accountState(key.account, tip)
      if (state.keyHash) key = await store.reconcile(key, state.keyHash)
      else if (identityV2(key.pk).address !== key.account)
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
                  (await store.current()).pk !== key.pk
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
            prepareRotation: async () => legacyOnly(),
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
      type Spend = { eth: bigint; token?: { asset: Currency; value: bigint } }
      /** Pays the fee in test ETH when the account can, otherwise through the sponsor in test USDC. */
      function plan(
        calls: CallV2[],
        spend: Spend,
        forceSponsor = false,
        extraProofs?: Hex[]
      ) {
        const params = {
          pk: key.pk,
          account: key.account,
          chainId: hegota.chainId,
          nonce: state.nonce,
          active: state.active,
          calls,
          maxFeePerGas: price,
          priorityFeePerGas: TIP,
          extraProofs,
        }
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
          if (
            spend.token &&
            balance(now, spend.token.asset) < spend.token.value
          )
            throw Error(
              "Not enough test " +
                spend.token.asset.symbol +
                " for this amount."
            )
          const fromUsdc =
            spend.token &&
            isAddressEqual(spend.token.asset.address, usdc.address)
              ? spend.token.value
              : 0n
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
                (await store.current()).pk !== key.pk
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
            t ? { eth: 0n, token: { asset: t, value } } : { eth: value },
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
              ? { eth: 0n, token: { asset: input, value } }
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
            throw Error("This passkey cannot encrypt a recovery file.")
          const sealed = await store.wrapRecovery(passkey.kek, key)
          const record: RecoveryRecord = {
            v: 1,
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
            throw Error("Recovery upload failed. Keep your encrypted file.")
          if (!existing) await vault.addPasskey(passkey)
        },
        async prepareRotation() {
          if (!state.active)
            throw Error("Send your first payment before replacing the key.")
          const next = await store.replacement(key)
          return {
            account: display(next.account, next.pk),
            review: () =>
              review(
                { kind: "rotate" },
                [],
                { eth: 0n },
                { next, label: "New signing key" }
              ),
          }
        },
        async checkProof() {
          await checkControl(key)
          await authorize("Qrypt Hegotá key check " + toHex(random(8)))
        },
      } satisfies View
    },
  }
}
