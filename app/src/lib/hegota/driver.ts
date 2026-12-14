import { formatEther, keccak256, toHex, isAddressEqual, type Hex } from "viem"
import { build } from "../../../../packages/protocol/src/hegota-account"
import { hegota } from "../../../../packages/protocol/src/hegota-network"
import { checkNetwork } from "../../../../packages/protocol/src/profiles"
import { encodeHegota, hegotaHashes } from "../../../../packages/protocol/src/hegota"
import type { WalletDriver, Activity } from "../wallet/driver"
import { random, type VaultApi } from "../vault/core"
import { keys, exclusive, profile } from "./keys"
import { read, RpcRejection } from "./rpc"

type Account = Awaited<ReturnType<ReturnType<typeof keys>["current"]>>
type Block = { number: Hex; hash: Hex; timestamp: Hex; baseFeePerGas: Hex }
const block = (tag: string) => read<Block>("eth_getBlockByNumber", tag, false)
async function inspect(a: Account) {
  const [chain, origin, tip] = await Promise.all([read<Hex>("eth_chainId"), block("0x0"), block("latest")])
  checkNetwork(hegota, chain, origin.hash)
  if (!tip || !Number.isFinite(Number(tip.timestamp)) || Math.abs(Date.now() / 1000 - Number(tip.timestamp)) > 120)
    throw Error("Hegotá head is stale. Payments paused.")
  const get = (method: string, address = a.address) => read<Hex>(method, address, tip.number)
  const [code, funds, nonce, deployer] = await Promise.all([
    get("eth_getCode"),
    get("eth_getBalance"),
    get("eth_getTransactionCount"),
    get("eth_getCode", hegota.deployer),
  ])
  if (keccak256(deployer) !== hegota.deployerHash) throw Error("Hegotá deployer mismatch.")
  const active = code !== "0x"
  if ((active && code.toLowerCase() !== a.runtime.toLowerCase()) || active !== BigInt(nonce) > 0n)
    throw Error("Unexpected account code or nonce.")
  return { active, funds: BigInt(funds), nonce: BigInt(nonce), block: Number(tip.number), base: BigInt(tip.baseFeePerGas) }
}
type Attempt = Activity & { frames: number }
type Receipt = {
  transactionHash: Hex
  blockHash: Hex
  blockNumber: Hex
  status: Hex
  frameReceipts?: { status: Hex }[]
  gasUsed: Hex
  effectiveGasPrice: Hex
}
const unsupported = () => {
  throw Error("Hegotá devnet-0 supports self-paid test ETH transfers only.")
}
export function hegotaDriver(vault: VaultApi): WalletDriver {
  const store = keys(vault)
  return {
    vault,
    network: hegota,
    signature: "leanSPHINCS",
    nativeProof: true,
    create: (protection) => store.install(toHex(random(32)), protection),
    recover: unsupported,
    async restore(file, password, protection) {
      const { key } = await store.unpack(file, password)
      await store.install(key, protection)
    },
    backup: store.backup,
    async verifyBackup(file, password, target) {
      const { account } = await store.unpack(file, password)
      if (account.pk !== target.keyId || account.address !== target.address)
        throw Error("Backup belongs to another account.")
    },
    async refresh(local) {
      const a = await store.current()
      const account = { address: a.address, keyId: a.pk }
      local(account)
      const state = await inspect(a)
      const key = profile + ".activity." + a.address
      const history = (): Attempt[] => JSON.parse(localStorage.getItem(key) ?? "[]")
      const save = (entry: Attempt) =>
        localStorage.setItem(key, JSON.stringify([entry, ...history().filter((x) => x.hash !== entry.hash)].slice(0, 50)))
      const attempt = history()[0] ?? null
      if (attempt?.status === "pending") {
        const r = await read<Receipt | null>("eth_getTransactionReceipt", attempt.hash)
        if (r && Number(r.blockNumber) <= state.block) {
          if (r.transactionHash !== attempt.hash || (await block(r.blockNumber)).hash !== r.blockHash)
            throw Error("Receipt mismatch. Refresh before retrying.")
          const frames = r.frameReceipts
          attempt.status =
            Number(r.status) !== 1
              ? "failed"
              : frames?.length !== attempt.frames
                ? "unconfirmed"
                : frames.every((f) => Number(f.status) === 1)
                  ? "included"
                  : "failed"
          attempt.block = Number(r.blockNumber)
          if (r.effectiveGasPrice) attempt.fee = formatEther(BigInt(r.gasUsed) * BigInt(r.effectiveGasPrice)) + " ETH"
          save(attempt)
        }
      }
      return {
        account,
        state,
        history: history(),
        attempt,
        holdings: [],
        transfers: unsupported,
        swap: unsupported,
        mint: unsupported,
        checkProof: unsupported,
        signMessage: unsupported,
        prepareRotation: unsupported,
        saveRecovery: unsupported,
        payment(to, value, token, sponsored) {
          if (token || sponsored) return unsupported()
          if (value <= 0n || isAddressEqual(to, a.address) || BigInt(to) === 0n)
            throw Error("Choose another recipient and a positive test ETH amount.")
          const price = state.base * 2n + 2000000000n
          const tx = build({
            pk: a.pk,
            chainId: hegota.chainId,
            nonce: state.nonce,
            active: state.active,
            to,
            value,
            maxFeePerGas: price,
            priorityFeePerGas: 1000000000n,
          })
          if (tx.maxFee > 10n ** 17n || value + tx.maxFee > state.funds)
            throw Error("Insufficient test ETH for the payment and maximum fee, or network fees too high.")
          return {
            intent: { kind: "send", to, value },
            maximumFee: tx.maxFee,
            activates: !state.active,
            approve: () =>
              exclusive(async () => {
                const check = async () => {
                  const now = await inspect(a)
                  if (
                    history()[0]?.status === "pending" ||
                    now.nonce !== tx.nonce ||
                    now.active !== state.active ||
                    now.funds < value + tx.maxFee ||
                    now.base + tx.priorityFee > price
                  )
                    throw Error("Account or fees changed. Review the payment again.")
                }
                await check()
                const signed = await store.sign(a.pk, tx)
                await check()
                if ((await vault.state()) !== "unlocked" || (await store.current()).pk !== a.pk)
                  throw Error("Unlock and review the payment again.")
                const hash = hegotaHashes(signed).txHash
                const entry: Attempt = {
                  hash,
                  kind: "send",
                  status: "pending",
                  to,
                  label: formatEther(value) + " ETH",
                  frames: tx.frames.length,
                }
                save(entry)
                try {
                  const result = await read<Hex>("eth_sendRawTransaction", encodeHegota(signed))
                  if (result !== hash) throw Error("Unexpected transaction hash.")
                } catch (e) {
                  if (e instanceof RpcRejection) {
                    save({ ...entry, status: "rejected" })
                    throw e
                  }
                  throw Error("Submission uncertain. Check the transaction hash before retrying.", { cause: e })
                }
                return hash
              }),
          }
        },
      }
    },
  }
}
