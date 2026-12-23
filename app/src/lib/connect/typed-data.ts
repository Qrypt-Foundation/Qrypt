import {
  formatUnits,
  getAddress,
  getTypesForEIP712Domain,
  isAddress,
  isAddressEqual,
  type Address,
  type TypedDataDefinition,
} from "viem"
import { deployment } from "../../../../packages/protocol/src/deployment"
import { hegota } from "../../../../packages/protocol/src/hegota-network"
import { tokens } from "../hegota/assets"

type Field = { name: string; type: string }
type Types = Record<string, readonly Field[]>
type Json = Record<string, unknown>

/** Contracts Qrypt knows on this network. Anything else is shown as unknown. */
const CONTRACTS: Record<string, string> = Object.fromEntries(
  [
    [deployment.uniswap.permit2, "Permit2"],
    [deployment.uniswap.universalRouter, "Uniswap Universal Router"],
    [deployment.uniswap.poolManager, "Uniswap PoolManager"],
    [deployment.uniswap.positionManager, "Uniswap PositionManager"],
    [deployment.sponsor, "Qrypt sponsor"],
    ...tokens.map((t) => [t.address, "test " + t.symbol]),
  ].map(([address, name]) => [address.toLowerCase(), name])
)
function named(address: unknown) {
  if (typeof address !== "string" || !isAddress(address, { strict: false }))
    throw Error("Invalid typed data.")
  const name = CONTRACTS[address.toLowerCase()]
  return getAddress(address) + (name ? " (" + name + ")" : "")
}

/** `value` with only the fields its declared type names. The signature covers these and nothing else. */
function covered(types: Types, type: string, value: unknown): unknown {
  const item = /^(.*)\[\d*\]$/.exec(type)?.[1]
  if (item !== undefined) {
    if (!Array.isArray(value)) throw Error("Invalid typed data.")
    return value.map((v) => covered(types, item, v))
  }
  if (!Object.hasOwn(types, type)) return value
  const fields = types[type]
  if (!value || typeof value !== "object") throw Error("Invalid typed data.")
  return Object.fromEntries(
    fields.map((f) => [f.name, covered(types, f.type, (value as Json)[f.name])])
  )
}

const DETAILS = "address token,uint160 amount,uint48 expiration,uint48 nonce"
const PERMITTED = "address token,uint256 amount"
/** The exact fields the token and Permit2 contracts hash. A message that differs is not one of these permits. */
const PERMITS: Record<string, { fields: string; nested?: [string, string] }[]> = {
  Permit: [
    { fields: "address owner,address spender,uint256 value,uint256 nonce,uint256 deadline" },
    { fields: "address holder,address spender,uint256 nonce,uint256 expiry,bool allowed" },
  ],
  PermitSingle: [
    { fields: "PermitDetails details,address spender,uint256 sigDeadline", nested: ["PermitDetails", DETAILS] },
  ],
  PermitBatch: [
    { fields: "PermitDetails[] details,address spender,uint256 sigDeadline", nested: ["PermitDetails", DETAILS] },
  ],
  PermitTransferFrom: [
    { fields: "TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline", nested: ["TokenPermissions", PERMITTED] },
  ],
  PermitBatchTransferFrom: [
    { fields: "TokenPermissions[] permitted,address spender,uint256 nonce,uint256 deadline", nested: ["TokenPermissions", PERMITTED] },
  ],
}
PERMITS.PermitWitnessTransferFrom = PERMITS.PermitTransferFrom
PERMITS.PermitBatchWitnessTransferFrom = PERMITS.PermitBatchTransferFrom

function isPermit(types: Types, type: string) {
  const text = (name: string) => types[name]?.map((f) => f.type + " " + f.name).join(",")
  return Object.hasOwn(PERMITS, type) && PERMITS[type].some(({ fields, nested }) => {
    const mine = text(type) ?? ""
    const matches = type.includes("Witness") ? mine.startsWith(fields + ",") : mine === fields
    return matches && (!nested || text(nested[0]) === nested[1])
  })
}

function num(v: unknown) {
  try {
    return BigInt(v as string | number | bigint)
  } catch {
    throw Error("Invalid typed data.")
  }
}
/** A name the site chose, kept to one line so it cannot pass for text of ours. */
const label = (s: string) => s.replace(/[\p{C}\s]+/gu, " ").trim().slice(0, 80)
/** Permits use the largest number of their field for "no limit", and anything near it is as good as that. */
const UNLIMITED = 2n ** 128n
function sum(token: unknown, value: unknown) {
  const address = named(token)
  const known = tokens.find((t) => isAddressEqual(t.address, token as Address))
  if (num(value) >= UNLIMITED)
    return "any amount of " + (known ? "test " + known.symbol : "the token " + address)
  return known
    ? formatUnits(num(value), known.decimals) + " test " + known.symbol
    : num(value) + " base units of the token " + address
}
function when(seconds: unknown) {
  const s = num(seconds)
  return s > 32_503_680_000n ? null : new Date(Number(s) * 1000).toLocaleString()
}
const by = (seconds: unknown) => {
  const date = when(seconds)
  return date ? "The signature has to be used before " + date + "." : "The signature can be used at any time."
}

/** A permit in plain words: who may spend how much of what, and until when. */
function describePermit(type: string, m: Json, contract: unknown, account: Address): string[] {
  const spender = named(m.spender)
  if (type === "Permit") {
    const owner = m.owner ?? m.holder
    const other =
      typeof owner === "string" && isAddress(owner, { strict: false }) && isAddressEqual(owner, account)
        ? []
        : ["It is about another account, " + named(owner) + "."]
    const none = "allowed" in m ? !m.allowed : num(m.value) === 0n
    if (none) return ["This takes away " + spender + "'s permission to spend " + sum(contract, UNLIMITED) + ".", ...other]
    const deadline = "expiry" in m ? (num(m.expiry) === 0n ? UNLIMITED : m.expiry) : m.deadline
    return [
      "This lets " + spender + " spend " + sum(contract, "allowed" in m ? UNLIMITED : m.value) + " from this account, with no end date.",
      by(deadline),
      ...other,
    ]
  }
  if (type.includes("TransferFrom")) {
    const items = (Array.isArray(m.permitted) ? m.permitted : [m.permitted]) as Json[]
    return [
      ...items.map((p) => "This lets " + spender + " take " + (num(p.amount) >= UNLIMITED ? "" : "up to ") + sum(p.token, p.amount) + " from this account, once."),
      by(m.deadline),
    ]
  }
  const items = (Array.isArray(m.details) ? m.details : [m.details]) as Json[]
  return [
    ...items.map((d) => {
      if (num(d.amount) === 0n) return "This takes away " + spender + "'s permission to spend " + sum(d.token, UNLIMITED) + "."
      const end = when(d.expiration)
      const until = num(d.expiration) === 0n ? "only in the block it is used in" : end ? "until " + end : "with no end date"
      return "This lets " + spender + " spend " + sum(d.token, d.amount) + " from this account, " + until + "."
    }),
    by(m.sigDeadline),
  ]
}

/**
 * An EIP-712 message for the approval page: what it does where Qrypt knows it, the contract and network it is for, then
 * every signed field. Fields outside the declared types are left out, because the signature does not cover them.
 */
export function describeTypedData(typed: TypedDataDefinition, account: Address) {
  const types = typed.types as unknown as Types
  const type = typed.primaryType as string
  const raw = typed.domain ?? {}
  if (type === "EIP712Domain") throw Error("Invalid typed data.")
  // A message that says it is for another network is refused, even where the signature would not cover that.
  if (raw.chainId != null && num(raw.chainId) !== hegota.chainId)
    throw Error("This message is for another network.")
  // The same default hashTypedData uses, so this is the domain that gets signed.
  const domain = covered(
    { EIP712Domain: getTypesForEIP712Domain({ domain: raw }), ...types },
    "EIP712Domain",
    raw
  ) as { name?: string; chainId?: number | string | bigint; verifyingContract?: string }
  const message = covered(types, type, typed.message) as Json

  const contract = domain.verifyingContract
  const known = contract != null && !!CONTRACTS[contract.toLowerCase()]
  const permit = isPermit(types, type)
  const lines = [
    "Sign " + label(type) + " for " + (label(domain.name ?? "") || "an unnamed app"),
    ...(permit ? [describePermit(type, message, contract, account).join("\n")] : []),
    [
      contract == null
        ? "Contract: none named"
        : "Contract: " + named(contract) + (known ? "" : ", not one Qrypt knows"),
      domain.chainId == null
        ? "Network: none named, so it may also count on another network"
        : "Network: " + hegota.label + " (chain " + hegota.chainId + ")",
    ].join("\n"),
    JSON.stringify(message, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2).replace(
      /\p{Cf}/gu,
      (c) => "\\u{" + c.codePointAt(0)!.toString(16) + "}"
    ),
  ]
  const warning = permit
    ? "This is a permission to move your tokens. Once you approve it, the address named above can use it without asking you again."
    : undefined
  return { lines, warning }
}
