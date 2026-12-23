import { network } from "../../../packages/protocol/src/networks"

export const BRAND = "Qrypt"

/** daisugi.fyi answers CORS preflights; the ethpandaops endpoint the server uses does not. */
export const NODE_RPC: string = import.meta.env.VITE_NODE_RPC ?? "https://daisugi.fyi/rpc"

/** The push watcher's VAPID public key (its private half lives only in the laptop's .qpay/push.env). */
export const VAPID_PUBLIC_KEY: string =
  import.meta.env.VITE_VAPID_PUBLIC_KEY ?? "BJOkFmkpXr4HrNrZ4TrdK8hPbWCs17314GEeBjrQCAnFiPAHwXq-JXbxFR3qkqdyk1GisysJMpChU1PFJJEw2sw"

/** Where the onboarding and config functions live. Empty on the website (same origin); absolute in the extension. */
export const API_BASE: string = import.meta.env.VITE_API_BASE ?? ""

export const links = {
  repo: "https://github.com/Qrypt-Foundation/Qrypt",
  telegram: "https://t.me/qryptdotmoney",
  faucet: network.faucet,
  contracts: "https://github.com/Qrypt-Foundation/Qrypt/tree/main/contracts",
  frametx: "https://github.com/Qrypt-Foundation/Qrypt/tree/main/packages/frametx",
  sponsor: "https://github.com/Qrypt-Foundation/Qrypt/blob/main/packages/frametx/src/sponsor.ts",
  connect: "https://github.com/Qrypt-Foundation/Qrypt/tree/main/extension",
  daisugi: "https://daisugi.fyi",
}

export const EXPLORER = "https://explorer.daisugi.fyi"
export const HEGOTA_EXPLORER = network.explorer
export const explorerTx = (hash: string) => `${EXPLORER}/tx/${hash}`

/** The first wallet payment proven end to end on Daisugi; numbers below are from its receipt. */
export const proof = {
  hash: "0xb9b798075bb0f521d3dcf9e0acb58f3feaeb57c0b4e82f72b583f323b3b7492e",
  block: 175_117,
  explorer: explorerTx("0xb9b798075bb0f521d3dcf9e0acb58f3feaeb57c0b4e82f72b583f323b3b7492e"),
  falconGas: 367_038,
  feeUsdc: "0.041",
}

/** Daisugi's public mempool budget for a transaction's VERIFY frames (declared limits plus signature costs). */
export const VERIFY_BUDGET = 500_000n

export interface FrameInfo {
  mode: "VERIFY" | "SENDER"
  name: string
  runsAs: string
  does: string
  /** From the proof transaction's receipt; replaced by live numbers after a send. */
  expectedGas: bigint
}

export const FRAMES: FrameInfo[] = [
  {
    mode: "VERIFY",
    name: "Falcon signature check",
    runsAs: "Your account",
    does: "Copies the signature hash and the 1,064-byte Falcon signature, checks them with the Falcon-512 verifier contract, approves execution.",
    expectedGas: 367_038n,
  },
  {
    mode: "VERIFY",
    name: "Gas sponsor",
    runsAs: "Sponsor (plain EOA)",
    does: "The node checks the sponsor's secp256k1 co-signature and approves payment. The sponsor signs only after checking the next frame repays it.",
    expectedGas: 2_600n,
  },
  {
    mode: "SENDER",
    name: "Repay gas in USDC",
    runsAs: "Your account",
    does: "usdc.transfer(sponsor, fee)",
    expectedGas: 32_212n,
  },
  {
    mode: "SENDER",
    name: "Payment",
    runsAs: "Your account",
    does: "usdc.transfer(recipient, amount)",
    expectedGas: 24_912n,
  },
]
