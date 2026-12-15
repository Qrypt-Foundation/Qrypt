import { sha256, toHex, hashMessage } from "viem"
import { askPasskey, createPasskey } from "../passkey"
import { recoveryMessage, type RecoveryRecord } from "../recovery-format"
import { API_BASE, NODE_RPC } from "../site"
import type { VaultApi } from "@/lib/vault/core"
import type { WalletDriver, Review } from "@/lib/wallet/driver"
import { daisugiLean } from "../../../../packages/protocol/src/profiles"
import { keyring, type Account } from "./keys"
import { history, checkProof, inspect, latest, quote, submit } from "./network"
import type { Intent } from "./account"

import { token, recentTransfers } from "./assets"
import { findRoute, quote as poolQuote, swapCalls } from "../swap"
import { minOut, NATIVE, type UniswapDeployment } from "../uniswap-v4"
import deployment from "../../../../deployments/701563864.json"
import { client } from "../qpay"

const recoveryId = (credentialId: string) => sha256(toHex(daisugiLean.id + "/" + credentialId))
const display = (a: Account) => ({ address: a.address, keyId: a.pk })
export function leanDriver(vault: VaultApi): WalletDriver {
  const keys = keyring(vault)
  return {
    vault,
    network: daisugiLean.network,
    signature: daisugiLean.label,
    async create(protection) {
      await keys.install(await keys.fresh(), protection)
    },
    async recover() {
      const passkey = await askPasskey()
      const res = await fetch(API_BASE + "/api/recovery?id=" + recoveryId(passkey.credentialId))
      if (!res.ok) throw Error("No recovery available for this passkey. Try the encrypted file.")
      const { record: sealed } = (await res.json()) as { record: RecoveryRecord }
      const { account, record } = await keys.openRecovery(passkey.kek, sealed)
      if (account.address !== sealed.account || (await inspect(account)).pk !== account.pk)
        throw Error("This recovery no longer controls the account. Restore the newest backup.")
      await keys.install(record, { passkey })
    },
    async restore(file, password, protection) {
      const { account, record } = await keys.unpack(file, password)
      if ((await inspect(account)).pk !== account.pk) throw Error("That backup no longer controls this address.")
      await keys.install(record, protection)
    },
    backup: keys.backup,
    async verifyBackup(file, password, target) {
      const { account } = await keys.unpack(file, password)
      if (account.address !== target.address || account.pk !== target.keyId) throw Error("This file contains a different key.")
    },
    async refresh(local) {
      const saved = await keys.current()
      local(display(saved))
      const state = await inspect(saved)
      const account = await keys.reconcile(saved, state.pk)
      const attempt = await latest(account.address, state)
      function review(intent: Intent, next?: Account): Review {
        const prepared = quote(account, state, intent)
        return {
          intent,
          activates: prepared.tx.nonce === 0n,
          sponsorFee: prepared.sponsorFee,
          maximumFee: prepared.tx.fees.maxFee,
          async approve() {
            return (await submit(keys.sign, account, prepared, next)).hash
          },
        }
      }
      return {
        account: display(account),
        state: { active: state.nonce > 0n, funds: state.funds, block: state.block },
        attempt,
        history: history(account.address),
        transfers: () => recentTransfers(NODE_RPC, account.address, state.block),
        holdings: state.holdings,
        payment: (to, value, asset, sponsored) =>
          review({ kind: "send", to, value, token: asset ? token(asset) : undefined, sponsored }),
        async swap(value, from, to) {
          const input = from ? token(from) : undefined,
            output = to ? token(to) : undefined
          const pools = deployment.uniswap as UniswapDeployment
          const route = findRoute(pools, from ?? NATIVE, to ?? NATIVE)
          if (!route || value <= 0n || value >= 2n ** 128n) throw Error("Choose a valid amount and two different assets.")
          const q = await poolQuote(client, pools, route, value)
          const minimum = minOut(q.amountOut, 50)
          if (minimum <= 0n) throw Error("Swap output is too small.")
          const deadline = BigInt(Math.floor(q.quotedAt / 1000) + 120)
          const calls = swapCalls(pools, route, value, minimum, deadline, {
            in: input?.symbol ?? "ETH",
            out: output?.symbol ?? "ETH",
          })
          return review({ kind: "swap", input, output, value, expected: q.amountOut, minimum, deadline, calls })
        },
        mint: (address, value) => {
          if (value <= 0n) throw Error("Invalid mint amount.")
          return review({ kind: "mint", token: token(address), value })
        },
        async saveRecovery() {
          const existing = await vault.passkey()
          const created = existing ? null : await createPasskey("Qrypt " + account.address.slice(0, 10))
          const passkey = existing ? await askPasskey(existing.credentialId) : created?.ok ? created.key : null
          if (!passkey) throw Error("This passkey cannot encrypt a recovery file.")
          const sealed = await keys.wrapRecovery(passkey.kek, account)
          const record: RecoveryRecord = { v: 1, account: account.address, ...sealed, prfSalt: passkey.prfSalt }
          const id = recoveryId(passkey.credentialId)
          const ts = Date.now()
          const signature = await checkProof(keys.sign, account, hashMessage(recoveryMessage(id, record, ts)))
          const res = await fetch(API_BASE + "/api/recovery", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id, record, ts, signature }),
          })
          if (!res.ok) throw Error("Recovery upload failed. Keep your encrypted file.")
          if (!existing) await vault.addPasskey(passkey)
        },
        approval: () => Promise.reject(Error("Daisugi retired on 14 December 2026.")),
        signMessage: (digest) => checkProof(keys.sign, account, digest),
        authorize: () => Promise.reject(Error("Daisugi retired on 14 December 2026.")),
        async prepareRotation() {
          const next = await keys.replacement(account)
          return { account: display(next), review: () => review({ kind: "rotate", next: next.pk }, next) }
        },
        async checkProof() {
          await checkProof(keys.sign, account)
        },
      }
    },
  }
}
