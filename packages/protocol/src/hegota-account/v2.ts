// Hegotá devnet-0 Qrypt account v2: key in storage, rotation, Safe-style approved hashes, sponsored gas, batches.
// Browser-safe: viem and the offline Hegotá codec only. No RPC, keys, signing or broadcast.
// Rules follow ethereum/execution-specs 58942c65b3 (Bogotá, EIP-8141 proof frames). v1 (index.ts) is unchanged.
import {
  concat,
  encodeFunctionData,
  getContractAddress,
  isAddress,
  isHex,
  keccak256,
  pad,
  size,
  slice,
  toEventSelector,
  toFunctionSelector,
  toHex,
  type Address,
  type Hex,
} from "viem";
import { hegotaHashes, leanProofFrame, type HegotaTx, type ProofFrame } from "../hegota.ts";
import { hegotaFixture } from "../profiles.ts";
import { CREATE2_DEPLOYER, LEANSPHINCS_VERIFIER, SALT, maxGas } from "./index.ts";

export const SECP256K1_VERIFIER: Address = "0x00000000000000000000000000000000000081a1";

export const SELECTOR = {
  rotate: toFunctionSelector("rotate(address,bytes32)"),
  approveHash: toFunctionSelector("approveHash(bytes32)"),
  isValidSignature: toFunctionSelector("isValidSignature(bytes32,bytes)"),
  signer: toFunctionSelector("signer()"),
} as const;
export const EVENT = {
  /** `SignerRotated(address indexed verifier, bytes32 indexed keyHash)`, logged by `rotate`. */
  SignerRotated: toEventSelector("SignerRotated(address,bytes32)"),
  /** `HashApproved(bytes32 indexed hash)`, logged by `approveHash`. */
  HashApproved: toEventSelector("HashApproved(bytes32)"),
} as const;
export const ERC1271_MAGIC: Hex = "0x1626ba7e";
/** Storage: slot 0 `verifier`, slot 1 `keyHash`, `approved[h]` at `keccak256(h ‖ 2)` (a Solidity mapping at slot 2). */
export const approvedSlot = (hash: Hex): Hex => keccak256(concat([pad(hash, { size: 32 }), toHex(2, { size: 32 })]));

// A two-pass assembler for the listings below: `label:` places a JUMPDEST, `@label` pushes its offset (PUSH1),
// `PUSHn 0x..` pushes a literal of exactly n bytes, `;` starts a comment.
const OPCODES: Record<string, number> = {
  STOP: 0x00, EQ: 0x14, ISZERO: 0x15, SHL: 0x1b, SHR: 0x1c, KECCAK256: 0x20, ADDRESS: 0x30, CALLER: 0x33,
  CALLDATALOAD: 0x35, CALLDATASIZE: 0x36, CODECOPY: 0x39, MLOAD: 0x51, MSTORE: 0x52, SLOAD: 0x54, SSTORE: 0x55,
  JUMP: 0x56, JUMPI: 0x57, JUMPDEST: 0x5b, PUSH0: 0x5f, DUP1: 0x80, DUP2: 0x81, DUP3: 0x82, LOG2: 0xa2, LOG3: 0xa3,
  APPROVE: 0xaa, TXPARAM: 0xb0, FRAMEPARAM: 0xb3, HASCLAIM: 0xb4, RETURN: 0xf3, REVERT: 0xfd,
};
function assemble(source: string): Hex {
  const tokens = source.replace(/;[^\n]*/g, "").split(/\s+/).filter(Boolean);
  const labels: Record<string, number> = {};
  const emit = (resolve: boolean) => {
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      if (t.endsWith(":")) {
        labels[t.slice(0, -1)] = out.length;
        out.push(OPCODES.JUMPDEST);
      } else if (t.startsWith("@")) {
        const at = resolve ? labels[t.slice(1)] : 0;
        if (at === undefined || at > 0xff) throw Error(`assemble: label ${t}`);
        out.push(0x60, at);
      } else if (/^PUSH([1-9]|[12][0-9]|3[0-2])$/.test(t)) {
        const n = Number(t.slice(4));
        const literal = tokens[++i];
        if (!isHex(literal) || BigInt(literal) >= 1n << BigInt(8 * n)) throw Error(`assemble: ${t} ${literal}`);
        out.push(0x5f + n, ...Array.from({ length: n }, (_, k) => Number((BigInt(literal) >> BigInt(8 * (n - 1 - k))) & 0xffn)));
      } else if (t in OPCODES) out.push(OPCODES[t]);
      else throw Error(`assemble: ${t}`);
    }
    return out;
  };
  emit(false);
  return toHex(new Uint8Array(emit(true)));
}

/**
 * The account runtime. Frame-only opcodes (APPROVE 0xaa, TXPARAM 0xb0, FRAMEPARAM 0xb3, HASCLAIM 0xb4) halt outside a
 * frame transaction, so they sit only on paths a frame transaction reaches: the entry point's call and the account's
 * own SENDER frames. Plain payments and the two views run in any transaction type and in `eth_call`.
 */
export const RUNTIME_V2_SOURCE = `
      CALLER PUSH1 0xaa EQ @entry JUMPI                    ; the frame entry point calls VERIFY and DEFAULT frames
      CALLDATASIZE ISZERO @stop JUMPI                      ; no calldata: accept ETH from anyone
      PUSH0 CALLDATALOAD PUSH1 0xe0 SHR                    ; selector
      DUP1 PUSH4 ${SELECTOR.isValidSignature} EQ @isValidSignature JUMPI
      DUP1 PUSH4 ${SELECTOR.signer} EQ @signer JUMPI
      ADDRESS CALLER EQ ISZERO @revert JUMPI               ; the rest: only the account's own SENDER frames
      DUP1 PUSH4 ${SELECTOR.rotate} EQ @rotate JUMPI
      PUSH4 ${SELECTOR.approveHash} EQ @approveHash JUMPI
revert:
      PUSH0 PUSH0 REVERT
stop:
      STOP

entry:
      PUSH1 0x02 PUSH1 0x0a TXPARAM FRAMEPARAM             ; FRAMEPARAM(current frame, MODE)
      PUSH1 0x01 EQ ISZERO @stop JUMPI                     ; not VERIFY: STOP
      PUSH1 0x08 TXPARAM PUSH1 0x01 SLOAD PUSH0 SLOAD      ; SIG_HASH, keyHash, verifier
      HASCLAIM ISZERO @revert JUMPI                        ; no proof of the current key over the signing hash: REVERT
      PUSH1 0x06 PUSH1 0x0a TXPARAM FRAMEPARAM             ; FRAMEPARAM(current frame, ALLOWED_SCOPE)
      PUSH0 PUSH0 APPROVE                                  ; approve that scope, empty return data

isValidSignature:                                          ; isValidSignature(bytes32 hash, bytes): anyone
      PUSH1 0x04 CALLDATALOAD PUSH0 MSTORE PUSH1 0x02 PUSH1 0x20 MSTORE
      PUSH1 0x40 PUSH0 KECCAK256 SLOAD @magic JUMPI        ; approved[hash]
      PUSH4 0xffffffff @return4 JUMP
magic:
      PUSH4 ${ERC1271_MAGIC}
return4:
      PUSH1 0xe0 SHL PUSH0 MSTORE PUSH1 0x20 PUSH0 RETURN  ; bytes4, left-aligned in one word

signer:                                                    ; signer() returns (address verifier, bytes32 keyHash): anyone
      PUSH0 SLOAD PUSH0 MSTORE PUSH1 0x01 SLOAD PUSH1 0x20 MSTORE PUSH1 0x40 PUSH0 RETURN

rotate:                                                    ; rotate(address verifier, bytes32 keyHash): self only
      PUSH1 0x24 CALLDATALOAD PUSH1 0x04 CALLDATALOAD      ; verifier keyHash
      PUSH1 0x08 TXPARAM DUP3 DUP3 HASCLAIM                ; HASCLAIM(verifier, keyHash, SIG_HASH): the new key signed this tx
      ISZERO @revert JUMPI
      DUP1 PUSH0 SSTORE DUP2 PUSH1 0x01 SSTORE             ; slot 0 = verifier, slot 1 = keyHash
      PUSH32 ${EVENT.SignerRotated} PUSH0 PUSH0 LOG3
      STOP

approveHash:                                               ; approveHash(bytes32 hash): self only
      PUSH1 0x04 CALLDATALOAD DUP1 PUSH0 MSTORE PUSH1 0x02 PUSH1 0x20 MSTORE
      PUSH1 0x01 PUSH1 0x40 PUSH0 KECCAK256 SSTORE         ; approved[hash] = 1
      PUSH32 ${EVENT.HashApproved} PUSH0 PUSH0 LOG2
      STOP
`;
export const RUNTIME_V2: Hex = assemble(RUNTIME_V2_SOURCE);

/** Constructor: store the two 32-byte arguments that follow the runtime, then return the runtime. */
const initPrefix = (at: number) => {
  const runtime = size(RUNTIME_V2);
  return assemble(`
      PUSH1 0x40 PUSH2 ${toHex(at + runtime, { size: 2 })} PUSH0 CODECOPY   ; memory[0, 64) = verifier, keyHash
      PUSH0 MLOAD PUSH0 SSTORE PUSH1 0x20 MLOAD PUSH1 0x01 SSTORE
      PUSH2 ${toHex(runtime, { size: 2 })} PUSH1 ${toHex(at)} PUSH0 CODECOPY
      PUSH2 ${toHex(runtime, { size: 2 })} PUSH0 RETURN
  `);
};
export const INIT_PREFIX_V2: Hex = initPrefix(size(initPrefix(0)));

function word(value: Hex, what: string) {
  if (!isHex(value) || size(value) > 32) throw Error(`Expected a 32-byte ${what}.`);
  return pad(value.toLowerCase() as Hex, { size: 32 });
}
function publicKey(pk: Hex) {
  if (!isHex(pk) || size(pk) !== 36) throw Error("Expected a 36-byte Hegotá leanSPHINCS public key.");
  return pk.toLowerCase() as Hex;
}
const lower = (a: Address) => a.toLowerCase() as Address;

export const initCodeV2 = (verifier: Address, keyHash: Hex): Hex =>
  concat([INIT_PREFIX_V2, RUNTIME_V2, word(verifier, "verifier"), word(keyHash, "key hash")]);

/** The counterfactual account for an initial signer. The address never changes, including after `rotate`. */
export function identityFor(verifier: Address, keyHash: Hex): { address: Address; initcode: Hex; runtime: Hex } {
  if (!isAddress(verifier, { strict: false })) throw Error("Expected a verifier address.");
  const initcode = initCodeV2(verifier, keyHash);
  const address = lower(getContractAddress({ opcode: "CREATE2", from: CREATE2_DEPLOYER, salt: SALT, bytecode: initcode }));
  return { address, initcode, runtime: RUNTIME_V2 };
}
/** The account whose initial key is the leanSPHINCS public key `pk`. */
export const identityV2 = (pk: Hex) => identityFor(LEANSPHINCS_VERIFIER, keccak256(publicKey(pk)));

/**
 * Gas per frame, measured in the reference client (spikes/hegota-client/account-v2.ts) with headroom. Unused gas of
 * either kind is refunded, so headroom only raises the escrow. State budgets are exact worst cases.
 */
export const GAS_V2 = {
  /** WARM_ACCESS 100 + PROTOCOL_VERIFIER_LEANSPHINCS 21,200. Always charged in full. */
  proof: 21300n,
  /** WARM_ACCESS 100 + PROTOCOL_VERIFIER_SECP256K1 3,000. Always charged in full. */
  secpProof: 3100n,
  /** Measured 39,606: cold deployer, CREATE2, two fresh SSTOREs (2,100 cold + 10,000 write each), code deposit. */
  deploy: 46000n,
  /** Code deposit (bytes x 1,530) + 2 x STORAGE_SET 97,920 + NEW_ACCOUNT 183,600 when the address holds no ETH yet. */
  deployState: BigInt(size(RUNTIME_V2)) * 1530n + 2n * 97920n + 183600n,
  /** Measured 4,397 with cold slots (repeat) and 397 warm (first spend): two SLOADs, HASCLAIM, APPROVE. */
  verify: 6000n,
  /** The sponsor's default code: measured 3,000 (cold access to the sponsor). */
  sponsorVerify: 5000n,
  /** A plain ETH payment: 3,000 measured to an address without code (v1 `GAS.send`). */
  send: 30000n,
  /** NEW_ACCOUNT for a payment recipient that does not exist yet. Refunded otherwise. */
  sendState: 183600n,
  /** MockUSDC `transfer` to a fresh holder measured 29,912. Other tokens cost more; unused gas is refunded. */
  erc20Transfer: 45000n,
  /** STORAGE_SET for a recipient whose token balance is zero. Refunded otherwise. */
  erc20TransferState: 97920n,
  /** `rotate`: measured 12,000 for a new key hash and 22,000 when the verifier changes too (slots warm from VERIFY). */
  rotate: 30000n,
  /** `approveHash`: measured 13,570 (fresh SSTORE, KECCAK256, LOG2). Its state charge is one STORAGE_SET. */
  approveHash: 20000n,
  approveHashState: 97920n,
} as const;

/** One SENDER frame. `to: null` targets the account itself (`rotate`, `approveHash`). */
export interface CallV2 {
  to: Address | null;
  value: bigint;
  data: Hex;
  execution: bigint;
  state: bigint;
  /** Run atomically with the next call (ATOMIC_BATCH). `atomic` sets this on every call but the last. */
  batchWithNext?: boolean;
}

export const paymentCall = (to: Address, value: bigint): CallV2 => ({ to: lower(to), value, data: "0x", execution: GAS_V2.send, state: GAS_V2.sendState });

export const erc20TransferCall = (token: Address, to: Address, amount: bigint): CallV2 => ({
  to: lower(token),
  value: 0n,
  data: encodeFunctionData({
    abi: [{ type: "function", name: "transfer", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [{ type: "bool" }] }],
    args: [to, amount],
  }),
  execution: GAS_V2.erc20Transfer,
  state: GAS_V2.erc20TransferState,
});

/** Onchain message approval: afterwards `isValidSignature(hash, *)` returns the ERC-1271 magic value. */
export const approveHashCall = (hash: Hex): CallV2 => ({
  to: null,
  value: 0n,
  data: concat([SELECTOR.approveHash, word(hash, "hash")]),
  execution: GAS_V2.approveHash,
  state: GAS_V2.approveHashState,
});

/**
 * Rotate to the leanSPHINCS key `newPk`. `rotate` requires a claim by the new key over the signing hash, so spread both
 * fields into `buildV2` and sign the transaction with the current key and the new key (`signHegota` twice).
 */
export function rotationCalls(newPk: Hex): { calls: CallV2[]; extraProofs: Hex[] } {
  const keyHash = keccak256(publicKey(newPk));
  return {
    calls: [{ to: null, value: 0n, data: concat([SELECTOR.rotate, word(LEANSPHINCS_VERIFIER, "verifier"), keyHash]), execution: GAS_V2.rotate, state: 0n }],
    extraProofs: [publicKey(newPk)],
  };
}

export interface BuildV2Params {
  /** The account's current 36-byte leanSPHINCS public key: the key stored in slot 1 (as its hash). */
  pk: Hex;
  /** The account address. Defaults to `identityV2(pk).address`; pass it after a rotation. */
  account?: Address;
  chainId: bigint;
  /** `eth_getTransactionCount(account)`. 0 before the first spend, 2 after it. */
  nonce: bigint;
  /** `eth_getCode(account) === RUNTIME_V2`. False adds the deploy frame, which needs `pk` to be the initial key. */
  active: boolean;
  /** SENDER frames, in order. At least one. */
  calls: CallV2[];
  /** All calls succeed or none take effect. The fee is charged either way. */
  atomic?: boolean;
  /** An EOA that pays the gas: it signs the signing hash (`fillSponsorProof`). The account then pays only values. */
  sponsor?: Address;
  /** The most paid per unit of gas used, base fee plus tip. `maxFee = maxFeePerGas x maxGas(tx)`. */
  maxFeePerGas: bigint;
  /** Defaults to `maxFeePerGas`. */
  priorityFeePerGas?: bigint;
  /** More 36-byte leanSPHINCS public keys to prove over the signing hash, such as the new key of a rotation. */
  extraProofs?: Hex[];
}

const zeroSignature = toHex(new Uint8Array(5646));
const leanProof = (pk: Hex): ProofFrame => ({ ...leanProofFrame(publicKey(pk), null, zeroSignature), execution: GAS_V2.proof });
/** A secp256k1 PROOF frame claiming the signing hash for the address `signer`. `proof` defaults to a zero placeholder. */
export const secp256k1ProofFrame = (signer: Address, proof: Hex = toHex(new Uint8Array(65))): ProofFrame => ({
  mode: 3,
  flags: 0,
  target: SECP256K1_VERIFIER,
  execution: GAS_V2.secpProof,
  state: 0n,
  value: 0n,
  data: concat([pad(lower(signer), { size: 32 }), toHex(0, { size: 32 }), proof]),
});

/**
 * Unsigned v2 transaction: lean PROOF (placeholder), extra lean PROOFs, [sponsor secp256k1 PROOF placeholder],
 * [DEFAULT deploy], account VERIFY (flags 3, or 2 when sponsored), [sponsor VERIFY flags 1], then one SENDER frame per
 * call (ATOMIC_BATCH on all but the last when `atomic`). Sign with `signHegota(tx, signer)` once per lean key, then
 * `fillSponsorProof` when sponsored; the order does not matter, since the signing hash commits only to proof lengths.
 */
export function buildV2(p: BuildV2Params): HegotaTx {
  const pk = publicKey(p.pk);
  const initial = identityV2(pk);
  const account = lower(p.account ?? initial.address);
  if (!isAddress(account, { strict: false })) throw Error("Expected the account address.");
  if (p.chainId <= 0n || p.chainId >= 1n << 64n) throw Error("Expected a chain ID.");
  if (!p.active && (p.nonce !== 0n || account !== initial.address))
    throw Error("An inactive account sends its first spend at nonce 0, signed by its initial key.");
  if (p.nonce < 0n) throw Error("Expected a nonce.");
  if (!p.calls.length) throw Error("Expected at least one call.");
  for (const c of p.calls) {
    if (c.to !== null && (!isAddress(c.to, { strict: false }) || BigInt(c.to) === 0n)) throw Error("Call a nonzero address.");
    if (c.value < 0n || c.execution <= 0n || c.state < 0n || !isHex(c.data)) throw Error("Invalid call.");
  }
  if (p.calls[p.calls.length - 1].batchWithNext) throw Error("The last call has no next call to batch with.");
  if (p.sponsor !== undefined && (!isAddress(p.sponsor, { strict: false }) || lower(p.sponsor) === account))
    throw Error("The sponsor is an EOA other than the account.");
  if (p.maxFeePerGas <= 0n) throw Error("Expected a positive max fee per gas.");
  const tip = p.priorityFeePerGas ?? p.maxFeePerGas;
  if (tip < 0n || tip > p.maxFeePerGas) throw Error("The tip must be between zero and the max fee per gas.");
  const sponsor = p.sponsor === undefined ? undefined : lower(p.sponsor);

  const frames: ProofFrame[] = [
    leanProof(pk),
    ...(p.extraProofs ?? []).map(leanProof),
    ...(sponsor ? [secp256k1ProofFrame(sponsor)] : []),
    ...(p.active
      ? []
      : [{ mode: 0, flags: 0, target: CREATE2_DEPLOYER, execution: GAS_V2.deploy, state: GAS_V2.deployState, value: 0n, data: concat([SALT, initial.initcode]) } as const]),
    { mode: 1, flags: sponsor ? 2 : 3, target: null, execution: GAS_V2.verify, state: 0n, value: 0n, data: "0x" },
    ...(sponsor ? [{ mode: 1, flags: 1, target: sponsor, execution: GAS_V2.sponsorVerify, state: 0n, value: 0n, data: "0x" } as const] : []),
    ...p.calls.map((c, i): ProofFrame => ({
      mode: 2,
      flags: (p.atomic && i < p.calls.length - 1) || c.batchWithNext ? 4 : 0,
      target: c.to === null || lower(c.to) === account ? null : lower(c.to),
      execution: c.execution,
      state: c.state,
      value: c.value,
      data: c.data,
    })),
  ];
  if (frames.length > 64) throw Error("Too many calls for one transaction.");
  const tx: HegotaTx = { revision: hegotaFixture.envelope, chainId: p.chainId, nonce: p.nonce, sender: account, frames, maxFee: 0n, priorityFee: tip, blobs: [] };
  if (validationPrefix(tx).proofAndVerify >= MEMPOOL_PREFIX_CAP) throw Error("Too many proofs for the public mempool.");
  tx.maxFee = p.maxFeePerGas * maxGas(tx);
  return tx;
}

/** The sponsor VERIFY frame's target, if the transaction has one. */
export const sponsorOf = (tx: HegotaTx): Address | undefined =>
  tx.frames.find((f) => f.mode === 1 && f.flags === 1 && f.target !== null)?.target?.toLowerCase() as Address | undefined;

/** What the sponsor signs: the raw signing hash, no EIP-191 prefix (viem `account.sign({ hash })`). */
export const sponsorDigest = (tx: HegotaTx): Hex => hegotaHashes(tx).sigHash;

/**
 * Fill `signer`'s secp256k1 proof with a 65-byte signature `r ‖ s ‖ v` (v 0, 1, 27 or 28) over the signing hash. The
 * proof is `v ‖ r ‖ s` with v 0 or 1 and low s. The signature is not checked against `signer` here.
 */
export function fillSecp256k1Proof(tx: HegotaTx, signer: Address, signature: Hex): HegotaTx {
  if (!isHex(signature) || size(signature) !== 65) throw Error("Expected a 65-byte secp256k1 signature.");
  const v = Number(slice(signature, 64, 65));
  const parity = v >= 27 ? v - 27 : v;
  if (parity !== 0 && parity !== 1) throw Error("Invalid recovery id.");
  const s = BigInt(slice(signature, 32, 64));
  if (s === 0n || s > 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n) throw Error("Expected a low-s signature.");
  const key = pad(lower(signer), { size: 32 });
  const index = tx.frames.findIndex((f) => f.mode === 3 && f.target?.toLowerCase() === SECP256K1_VERIFIER && slice(f.data, 0, 32) === key);
  if (index < 0) throw Error("No secp256k1 proof frame for this signer.");
  const frames = tx.frames.slice();
  frames[index] = { ...secp256k1ProofFrame(signer, concat([toHex(parity, { size: 1 }), slice(signature, 0, 64)])), execution: tx.frames[index].execution };
  const filled = { ...tx, frames };
  if (hegotaHashes(filled).sigHash !== hegotaHashes(tx).sigHash) throw Error("Signing hash changed");
  return filled;
}

/** Fill the sponsor's proof: `fillSecp256k1Proof` for the target of the sponsor VERIFY frame. */
export function fillSponsorProof(tx: HegotaTx, signature: Hex): HegotaTx {
  const sponsor = sponsorOf(tx);
  if (!sponsor) throw Error("No sponsor VERIFY frame.");
  return fillSecp256k1Proof(tx, sponsor, signature);
}

/** Worst-case wei leaving each party: the account pays the values, and the fee escrow unless a sponsor pays it. */
export function maxCostV2(tx: HegotaTx): { account: bigint; sponsor: bigint } {
  const values = tx.frames.reduce((s, f) => s + f.value, 0n);
  return sponsorOf(tx) ? { account: values, sponsor: tx.maxFee } : { account: tx.maxFee + values, sponsor: 0n };
}

/** The live public mempool's cap on the declared PROOF + VERIFY execution budgets (measured on devnet-0). */
export const MEMPOOL_PREFIX_CAP = 100_000n;

/**
 * Sum of the declared execution budgets of the PROOF and VERIFY frames, the quantity the live public mempool caps at
 * `MEMPOOL_PREFIX_CAP`, and the same sum including every frame before the last VERIFY (the deploy frame).
 */
export function validationPrefix(tx: HegotaTx): { proofAndVerify: bigint; throughLastVerify: bigint } {
  const last = tx.frames.map((f) => f.mode).lastIndexOf(1);
  return {
    proofAndVerify: tx.frames.reduce((s, f) => s + (f.mode === 3 || f.mode === 1 ? f.execution : 0n), 0n),
    throughLastVerify: tx.frames.slice(0, last + 1).reduce((s, f) => s + f.execution, 0n),
  };
}
