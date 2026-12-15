// Hegotá devnet-0 leanSPHINCS account: counterfactual identity and unsigned payment builder.
// Browser-safe: viem and the offline Hegotá codec only. No RPC, keys, signing or broadcast.
// Rules follow ethereum/execution-specs 58942c65b3 (Bogotá, EIP-8141 proof frames).
import { concat, fromRlp, getContractAddress, isAddress, isHex, keccak256, size, slice, toHex, toRlp, type Address, type Hex } from "viem";
import { encodeHegota, leanProofFrame, type HegotaTx, type ProofFrame } from "../hegota.js";
import { hegotaFixture } from "../profiles.js";

/** What the live devnet served on 15 December 2026 (read-only RPC). Check `chainId` and `genesis` before signing. */
export const hegotaDevnet0 = {
  chainId: 705632405n,
  genesis: "0x5007c225d6a8656c8d3e01ec3cfa9823490b8df1f5e3835999162d7bfc48a758",
  rpc: "https://rpc.hegota-devnet-0.ethpandaops.io",
} as const;

/** Arachnid's deterministic CREATE2 deployer. Calldata is `salt (32) || initcode`. */
export const CREATE2_DEPLOYER: Address = "0x4e59b44847b379578588920ca78fbf26c0b4956c";
export const CREATE2_DEPLOYER_RUNTIME: Hex =
  "0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3";
export const LEANSPHINCS_VERIFIER: Address = "0x00000000000000000000000000000000000081a3";
/** The caller of every non-SENDER frame. */
export const FRAME_ENTRY_POINT: Address = "0x00000000000000000000000000000000000000aa";
export const SALT: Hex = toHex(0, { size: 32 });
/** Bytes 12+ of the initcode, copied out and returned: `PUSH1 0x0b CODESIZE SUB DUP1 PUSH1 0x0b PUSH0 CODECOPY PUSH0 RETURN`. */
const INIT_PREFIX: Hex = "0x600b380380600b5f395ff3";

/**
 * Gas per frame. Execution budgets are the reference client's measured use plus headroom; state budgets are the exact
 * charges (unused gas of either kind is refunded, so headroom only raises the escrow).
 */
export const GAS = {
  /** WARM_ACCESS 100 + PROTOCOL_VERIFIER_LEANSPHINCS 21,200. The full budget is always charged. */
  proof: 21300n,
  /** Measured 15,180 (cold deployer 3,000, CREATE2, initcode, 79-byte deposit). */
  deploy: 30000n,
  /** Measured 120,870 (79 code bytes x 1,530) for a funded address. Also covers NEW_ACCOUNT (183,600). */
  deployState: 304470n,
  /** Measured 194 (warm sender, TXPARAM, FRAMEPARAM, HASCLAIM, APPROVE). */
  verify: 5000n,
  /** Measured 3,000 for a recipient without code; a Qrypt account recipient adds a few opcodes. */
  send: 30000n,
  /** NEW_ACCOUNT, for a recipient that does not exist yet. Refunded otherwise. */
  sendState: 183600n,
} as const;

function publicKey(pk: Hex) {
  if (!isHex(pk) || size(pk) !== 36) throw Error("Expected a 36-byte Hegotá leanSPHINCS public key.");
  return pk.toLowerCase() as Hex;
}

/**
 * Account runtime (79 bytes) with `keccak256(pk)` inlined:
 *   CALLER != 0xaa                 -> STOP   (plain payments in, any transaction type)
 *   FRAMEPARAM(current, MODE) != 1 -> STOP   (only VERIFY frames authenticate)
 *   !HASCLAIM(0x81a3, key, SIG_HASH) -> REVERT
 *   APPROVE(FRAMEPARAM(current, ALLOWED_SCOPE))
 */
export function runtimeCode(pk: Hex): Hex {
  const key = keccak256(publicKey(pk)).slice(2);
  return `0x3360aa14600857005b6002600ab0b3600114601657005b6008b07f${key}6181a3b46045575f5ffd5b6006600ab0b35f5faa`;
}

export const initCode = (pk: Hex): Hex => concat([INIT_PREFIX, runtimeCode(pk)]);

/** The counterfactual account. Same on every chain with the deployer; funds may arrive before the first spend. */
export function identity(pk: Hex): { address: Address; runtime: Hex } {
  const runtime = runtimeCode(pk);
  const address = getContractAddress({ opcode: "CREATE2", from: CREATE2_DEPLOYER, salt: SALT, bytecode: initCode(pk) });
  return { address, runtime };
}

export interface BuildParams {
  /** 36-byte leanSPHINCS public key (`LeanSphincs.publicKey` from packages/lean/hegota). */
  pk: Hex;
  chainId: bigint;
  /** `eth_getTransactionCount(address)`. 0 before the first spend, 2 after it (CREATE2 sets 1, APPROVE adds 1). */
  nonce: bigint;
  /** `eth_getCode(address) === identity(pk).runtime`. False adds the deploy frame. */
  active: boolean;
  to: Address;
  value: bigint;
  /** The most paid per unit of gas used: base fee plus tip, capped by `maxFee = maxFeePerGas x maxGas`. */
  maxFeePerGas: bigint;
  /** Defaults to `maxFeePerGas`. */
  priorityFeePerGas?: bigint;
}

/**
 * Unsigned payment: PROOF (placeholder signature), [DEFAULT deploy], VERIFY, SENDER. Pass it to
 * `signHegota(tx, signer)` from packages/lean/hegota/protocol.ts, then `encodeHegota`.
 */
export function build(p: BuildParams): HegotaTx {
  const pk = publicKey(p.pk);
  const { address } = identity(pk);
  if (p.chainId <= 0n || p.chainId >= 1n << 64n) throw Error("Expected a chain ID.");
  if (p.nonce < 0n || (!p.active && p.nonce !== 0n)) throw Error("An inactive account sends its first spend at nonce 0.");
  if (!isAddress(p.to, { strict: false }) || BigInt(p.to) === 0n || p.to.toLowerCase() === address.toLowerCase())
    throw Error("Send to a different, nonzero address.");
  if (p.value <= 0n) throw Error("Enter a positive amount.");
  if (p.maxFeePerGas <= 0n) throw Error("Expected a positive max fee per gas.");
  const tip = p.priorityFeePerGas ?? p.maxFeePerGas;
  if (tip < 0n || tip > p.maxFeePerGas) throw Error("The tip must be between zero and the max fee per gas.");

  const zero = toHex(new Uint8Array(5646));
  const frames: ProofFrame[] = [
    { ...leanProofFrame(pk, null, zero), execution: GAS.proof },
    ...(p.active
      ? []
      : [{ mode: 0, flags: 0, target: CREATE2_DEPLOYER, execution: GAS.deploy, state: GAS.deployState, value: 0n, data: concat([SALT, initCode(pk)]) } as const]),
    { mode: 1, flags: 3, target: null, execution: GAS.verify, state: 0n, value: 0n, data: "0x" },
    { mode: 2, flags: 0, target: p.to.toLowerCase() as Address, execution: GAS.send, state: GAS.sendState, value: p.value, data: "0x" },
  ];
  const tx: HegotaTx = {
    revision: hegotaFixture.envelope,
    chainId: p.chainId,
    nonce: p.nonce,
    sender: address.toLowerCase() as Address,
    frames,
    maxFee: 0n,
    priorityFee: tip,
    blobs: [],
  };
  tx.maxFee = p.maxFeePerGas * maxGas(tx);
  return tx;
}

function tokens(data: Hex) {
  let n = 0n;
  for (let i = 2; i < data.length; i += 2) n += data.slice(i, i + 2) === "00" ? 1n : 4n;
  return n;
}

/** `validate_frame_transaction(tx).max_gas`: the gas the max fee must cover at the base fee. */
export function maxGas(tx: HegotaTx): bigint {
  const encoded = fromRlp(slice(encodeHegota(tx), 1)) as unknown as [unknown, unknown, unknown, unknown, Hex[][]];
  let intrinsic = 12000n + 475n * BigInt(tx.frames.length);
  let bytes = 0n;
  let budget = 0n;
  let state = 0n;
  tx.frames.forEach((f, i) => {
    intrinsic += 4n * (f.mode === 3 ? tokens(slice(f.data, 0, 64)) + 4n * BigInt(size(f.data) - 64) : tokens(f.data));
    if (f.value > 0n && f.target !== null && f.target.toLowerCase() !== tx.sender.toLowerCase()) intrinsic += 6000n;
    bytes += BigInt(size(toRlp(encoded[4][i])));
    budget += f.execution + f.state;
    state += f.state;
  });
  const floor = 12000n + 64n * bytes;
  return intrinsic + budget > floor + state ? intrinsic + budget : floor + state;
}

/** Worst-case wei leaving the account: the escrowed fee plus the value. The account must hold this before sending. */
export const maxCost = (tx: HegotaTx) => tx.maxFee + tx.frames.reduce((s, f) => s + f.value, 0n);
