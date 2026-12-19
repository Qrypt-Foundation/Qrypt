import { keccak256, toHex, type Address, type Hex } from "viem"
import { CREATE2_DEPLOYER_CODE_HASH } from "../create2"
import { RUNTIME_PREFIX_BYTES, TEMPLATE_INIT } from "./template"

// The same-address leanSPHINCS to Falcon-512 account from spikes/first-payment/migration. Experimental: no security
// review, local processor tests only, never deployed publicly. New accounts only. Deployed wallets keep their scheme.
export const agileProfile = {
  id: "qrypt-agile-lean-falcon-v0",
  label: "leanSPHINCS, then Falcon-512",
  templateHash: "0x8cc5cef6d38879a06f7882288167b0159d25b5eabd3afc5f0d9fd1f9b1b19d4d",
  deployerHash: CREATE2_DEPLOYER_CODE_HASH,
  leanVerifier: "0x6965c62ad830067492f1b5528aaef376a4ac4f76" as Address,
  leanVerifierHash: "0xcb1899cf8beccc7a966a04de3bdff0f24a4b32d6368fcfbb8c4d139b10b17aa9",
  falconVerifier: "0x1a6b5134731c8412c47ac88eff29a9937a9c269a" as Address,
  falconVerifierHash: "0x82466807fbbe2e036f1410eca05694861975933322fb30a0150a17071a6afcf0",
  leanSignatureBytes: 7740,
  falconSignatureBytes: 1064,
  falconKeyBytes: 1024,
  /** keccak256("QryptFalconKey(uint256 chainId,address account,bytes32 previous,bytes32 next)") */
  keyTypehash: "0xf038c1d7c04ce2924c7f32486235799056397c6b44f45932d49e60cb8e7c7c59",
  selectors: {
    setFalconKey: "0x1a16a6ee",
    isValidSignature: "0x1626ba7e",
    keyCommitment: "0x7d576ed1",
    leanPublicKey: "0x57a51c69",
  },
  /** Frame limits measured in spikes/first-payment/experiments.txt (pinned Nethermind af50ed1917). */
  gas: { create: 260_000n, leanVerify: 110_000n, falconVerify: 340_000n, management: 450_000n, transfer: 80_000n },
  /** Nethermind's default VERIFY work limit. Falcon-mode transactions declare 340,100 and exceed it. */
  defaultWorkLimit: 300_000n,
  maxPriorityFeePerGas: 1_000_000n,
} as const

if (keccak256(TEMPLATE_INIT) !== agileProfile.templateHash) throw Error("Unsupported agile account template.")
export const template = TEMPLATE_INIT
export const runtimePrefix: Hex = `0x${TEMPLATE_INIT.slice(-2 * RUNTIME_PREFIX_BYTES)}`
export const ZERO: Hex = toHex(0, { size: 32 })
