// Hegotá devnet-1 Qrypt account v3: the raw 40-byte leanSPHINCS key in storage, rotation, Safe-style approved hashes.
// Rules: EIP-8141 at 19ca3abf, the commit devnet-1 pins (160-bit leanSPHINCS: 40-byte key, 40-byte message).
// Browser-safe: viem only. No RPC, keys, signing or broadcast. The frame transaction builder arrives with the
// devnet-1 codec in packages/protocol/src/hegota.ts.
import {
  concat,
  decodeFunctionResult,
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

import { LEANSPHINCS_VERIFIER, MSG_LEN, PK_LEN } from "../../../lean/hegota/protocol.js";
import { CREATE2_DEPLOYER, ZERO_SALT } from "../create2.js";

export { CREATE2_DEPLOYER, LEANSPHINCS_VERIFIER };
export const SALT: Hex = ZERO_SALT;
export const KEY_BYTES = PK_LEN;
export const MSG_BYTES = MSG_LEN;
/** `k ‖ m` of every claim the account accepts: a 40-byte key and the 40-byte signature hash. */
export const CLAIM_LENGTHS: Hex = "0x2828";

const ABI = [
  { type: "function", name: "rotate", stateMutability: "nonpayable", inputs: [{ name: "verifier", type: "address" }, { name: "key", type: "bytes" }], outputs: [] },
  { type: "function", name: "approveHash", stateMutability: "nonpayable", inputs: [{ name: "hash", type: "bytes32" }], outputs: [] },
  { type: "function", name: "isValidSignature", stateMutability: "view", inputs: [{ name: "hash", type: "bytes32" }, { name: "signature", type: "bytes" }], outputs: [{ type: "bytes4" }] },
  { type: "function", name: "signer", stateMutability: "view", inputs: [], outputs: [{ name: "verifier", type: "address" }, { name: "key", type: "bytes" }] },
] as const;
export const ACCOUNT_V3_ABI = ABI;

export const SELECTOR_V3 = {
  rotate: toFunctionSelector("rotate(address,bytes)"),
  approveHash: toFunctionSelector("approveHash(bytes32)"),
  isValidSignature: toFunctionSelector("isValidSignature(bytes32,bytes)"),
  signer: toFunctionSelector("signer()"),
} as const;
export const EVENT_V3 = {
  /** `SignerRotated(address indexed verifier, bytes32 indexed keyHash)`, keyHash = keccak256(key). Same topic as v2. */
  SignerRotated: toEventSelector("SignerRotated(address,bytes32)"),
  HashApproved: toEventSelector("HashApproved(bytes32)"),
} as const;
export const ERC1271_MAGIC: Hex = "0x1626ba7e";
export const ERC1271_FAIL: Hex = "0xffffffff";

/** `approved[h]` lives at `keccak256(h ‖ 2)`, a Solidity mapping at slot 2. */
export const approvedSlot = (hash: Hex): Hex => keccak256(concat([word(hash, "hash"), toHex(2, { size: 32 })]));

// A two-pass assembler: `label:` places a JUMPDEST, `@label` pushes its offset (PUSH1), `PUSHn 0x..` pushes a literal
// of exactly n bytes, `;` starts a comment.
const OPCODES: Record<string, number> = {
  STOP: 0x00, EQ: 0x14, ISZERO: 0x15, OR: 0x17, SHL: 0x1b, SHR: 0x1c, KECCAK256: 0x20, ADDRESS: 0x30,
  CALLER: 0x33, CALLDATALOAD: 0x35, CALLDATASIZE: 0x36, CALLDATACOPY: 0x37, CODECOPY: 0x39, MLOAD: 0x51, MSTORE: 0x52,
  SLOAD: 0x54, SSTORE: 0x55, JUMP: 0x56, JUMPI: 0x57, JUMPDEST: 0x5b, PUSH0: 0x5f, DUP1: 0x80, DUP3: 0x82,
  SWAP1: 0x90, LOG2: 0xa2, LOG3: 0xa3, APPROVE: 0xaa, TXPARAM: 0xb0, FRAMEPARAM: 0xb3, HASCLAIM: 0xb4, RETURN: 0xf3,
  REVERT: 0xfd,
};
export function assemble(source: string): Hex {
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
 * Storage: slot 0 = `verifier (20) ‖ 0x2828 ‖ key[0:10]`, slot 1 = `key[10:40] ‖ 0x0000`. Stored this way, the two words
 * written at memory 0 and 32 put the claim `0x2828 ‖ key ‖ zero40` at memory 20, so VERIFY needs no shuffling.
 * The frame-only opcodes (APPROVE, TXPARAM, FRAMEPARAM, HASCLAIM) sit only on paths a frame transaction reaches: the
 * entry point's call and the account's own SENDER frames. Plain ETH and the two views run anywhere, including eth_call.
 */
export const RUNTIME_V3_SOURCE = `
      CALLER PUSH1 0xaa EQ @entry JUMPI                    ; the frame entry point calls VERIFY and DEFAULT frames
      CALLDATASIZE ISZERO @stop JUMPI                      ; no calldata: accept ETH from anyone
      PUSH0 CALLDATALOAD PUSH1 0xe0 SHR                    ; selector
      DUP1 PUSH4 ${SELECTOR_V3.isValidSignature} EQ @isValidSignature JUMPI
      DUP1 PUSH4 ${SELECTOR_V3.signer} EQ @signer JUMPI
      ADDRESS CALLER EQ ISZERO @revert JUMPI               ; the rest: only the account's own SENDER frames
      DUP1 PUSH4 ${SELECTOR_V3.rotate} EQ @rotate JUMPI
      PUSH4 ${SELECTOR_V3.approveHash} EQ @approveHash JUMPI
revert:
      PUSH0 PUSH0 REVERT
stop:
      STOP

entry:
      PUSH1 0x02 PUSH1 0x0a TXPARAM FRAMEPARAM             ; FRAMEPARAM(current frame, MODE)
      PUSH1 0x01 EQ ISZERO @stop JUMPI                     ; not VERIFY: STOP
      PUSH0 SLOAD PUSH0 MSTORE                             ; memory[0, 32) = verifier ‖ 0x2828 ‖ key[0:10]
      PUSH1 0x01 SLOAD PUSH1 0x20 MSTORE                   ; memory[32, 64) = key[10:40] ‖ 0; [64, 102) is fresh zero
      PUSH1 0x52 PUSH1 0x14 PUSH0 MLOAD PUSH1 0x60 SHR     ; length 82, offset 20, verifier
      HASCLAIM ISZERO @revert JUMPI                        ; no proof of the current key over the 40-byte signing hash
      PUSH1 0x06 PUSH1 0x0a TXPARAM FRAMEPARAM             ; FRAMEPARAM(current frame, ALLOWED_SCOPE)
      PUSH0 PUSH0 APPROVE                                  ; approve that scope, empty return data

isValidSignature:                                          ; isValidSignature(bytes32 hash, bytes): anyone
      PUSH1 0x04 CALLDATALOAD PUSH0 MSTORE PUSH1 0x02 PUSH1 0x20 MSTORE
      PUSH1 0x40 PUSH0 KECCAK256 SLOAD @magic JUMPI        ; approved[hash]
      PUSH4 ${ERC1271_FAIL} @return4 JUMP
magic:
      PUSH4 ${ERC1271_MAGIC}
return4:
      PUSH1 0xe0 SHL PUSH0 MSTORE PUSH1 0x20 PUSH0 RETURN  ; bytes4, left-aligned in one word

signer:                                                    ; signer() returns (address verifier, bytes key): anyone
      PUSH0 SLOAD DUP1 PUSH1 0x4a MSTORE                   ; key[0:10] lands at [96, 106); [74, 96) is overwritten below
      PUSH1 0x01 SLOAD PUSH1 0x6a MSTORE                   ; key[10:40] at [106, 136), zero after
      PUSH1 0x60 SHR PUSH0 MSTORE                          ; word 0: verifier
      PUSH1 0x40 PUSH1 0x20 MSTORE                         ; word 1: offset of key
      PUSH1 0x28 PUSH1 0x40 MSTORE                         ; word 2: length of key
      PUSH1 0xa0 PUSH0 RETURN

approveHash:                                               ; approveHash(bytes32 hash): self only
      PUSH1 0x04 CALLDATALOAD DUP1 PUSH0 MSTORE PUSH1 0x02 PUSH1 0x20 MSTORE
      PUSH1 0x01 PUSH1 0x40 PUSH0 KECCAK256 SSTORE         ; approved[hash] = 1
      PUSH32 ${EVENT_V3.HashApproved} PUSH0 PUSH0 LOG2
      STOP

rotate:                                                    ; rotate(address verifier, bytes key): self only
      PUSH1 0x04 CALLDATALOAD                              ; verifier'
      DUP1 PUSH1 0x10 SHL PUSH2 ${CLAIM_LENGTHS} OR PUSH0 MSTORE   ; memory[10, 30) = verifier', [30, 32) = 0x2828
      PUSH1 0x28 PUSH1 0x64 PUSH1 0x20 CALLDATACOPY        ; memory[32, 72) = key', read at its canonical ABI offset
      PUSH1 0x52 PUSH1 0x1e DUP3 HASCLAIM                  ; HASCLAIM(verifier', 30, 82): the new key signed this tx
      ISZERO @revert JUMPI
      PUSH1 0x0a MLOAD PUSH0 SSTORE                        ; slot 0 = verifier' ‖ 0x2828 ‖ key'[0:10]
      PUSH1 0x2a MLOAD PUSH1 0x01 SSTORE                   ; slot 1 = key'[10:40] ‖ 0
      PUSH1 0x28 PUSH1 0x20 KECCAK256 SWAP1                ; keyHash under verifier'
      PUSH32 ${EVENT_V3.SignerRotated} PUSH0 PUSH0 LOG3
      STOP
`;
export const RUNTIME_V3: Hex = assemble(RUNTIME_V3_SOURCE);

/** Constructor: store the two storage words that follow the runtime, then return the runtime. */
const initPrefix = (at: number) => {
  const runtime = size(RUNTIME_V3);
  return assemble(`
      PUSH1 0x40 PUSH2 ${toHex(at + runtime, { size: 2 })} PUSH0 CODECOPY   ; memory[0, 64) = slot 0, slot 1
      PUSH0 MLOAD PUSH0 SSTORE PUSH1 0x20 MLOAD PUSH1 0x01 SSTORE
      PUSH2 ${toHex(runtime, { size: 2 })} PUSH1 ${toHex(at)} PUSH0 CODECOPY
      PUSH2 ${toHex(runtime, { size: 2 })} PUSH0 RETURN
  `);
};
export const INIT_PREFIX_V3: Hex = initPrefix(size(initPrefix(0)));

function word(value: Hex, what: string): Hex {
  if (!isHex(value) || size(value) > 32) throw Error(`Expected a 32-byte ${what}.`);
  return pad(value.toLowerCase() as Hex, { size: 32 });
}
function publicKey(pk: Hex): Hex {
  if (!isHex(pk) || size(pk) !== KEY_BYTES) throw Error("Expected a 40-byte leanSPHINCS public key.");
  if (BigInt(pk) === 0n) throw Error("A claim key cannot be zero.");
  return pk.toLowerCase() as Hex;
}
function verifierAddress(verifier: Address): Address {
  if (!isAddress(verifier, { strict: false })) throw Error("Expected a verifier address.");
  return verifier.toLowerCase() as Address;
}

/** The claim VERIFY and `rotate` test: `0x2828 ‖ key ‖ zero40`, which a proof frame resolves to the signing hash. */
export const accountClaim = (pk: Hex): Hex => concat([CLAIM_LENGTHS, publicKey(pk), toHex(0, { size: MSG_BYTES })]);

/** The two storage words for a signer, as the constructor and `rotate` write them. */
export function storageWords(pk: Hex, verifier: Address = LEANSPHINCS_VERIFIER): [Hex, Hex] {
  const packed = concat([verifierAddress(verifier), CLAIM_LENGTHS, publicKey(pk), "0x0000"]);
  return [slice(packed, 0, 32), slice(packed, 32, 64)];
}

export const initCodeV3 = (pk: Hex, verifier: Address = LEANSPHINCS_VERIFIER): Hex =>
  concat([INIT_PREFIX_V3, RUNTIME_V3, ...storageWords(pk, verifier)]);

/** The counterfactual account of an initial key: CREATE2 through the Arachnid deployer, salt 0. Survives rotation. */
export function identityV3(pk: Hex, verifier: Address = LEANSPHINCS_VERIFIER): { address: Address; initcode: Hex; runtime: Hex } {
  const initcode = initCodeV3(pk, verifier);
  const address = getContractAddress({ opcode: "CREATE2", from: CREATE2_DEPLOYER, salt: SALT, bytecode: initcode }).toLowerCase() as Address;
  return { address, initcode, runtime: RUNTIME_V3 };
}

/** Calldata for the deployer (`salt ‖ initcode`), sent by any EOA or DEFAULT frame to `CREATE2_DEPLOYER`. */
export const deployCalldataV3 = (pk: Hex, verifier: Address = LEANSPHINCS_VERIFIER): Hex => concat([SALT, initCodeV3(pk, verifier)]);

/**
 * `rotate(verifier, key)` calldata, for a SENDER frame to the account itself. The transaction must also carry a proof
 * of `accountClaim(newPk)` under `verifier`: the new key signs the same transaction as the current key.
 */
export const rotateCalldata = (newPk: Hex, verifier: Address = LEANSPHINCS_VERIFIER): Hex =>
  encodeFunctionData({ abi: ABI, functionName: "rotate", args: [verifierAddress(verifier), publicKey(newPk)] });

/** `approveHash(hash)` calldata, for a SENDER frame to the account itself. Afterwards `isValidSignature(hash, *)` passes. */
export const approveHashCalldata = (hash: Hex): Hex =>
  encodeFunctionData({ abi: ABI, functionName: "approveHash", args: [word(hash, "hash")] });

export const isValidSignatureCalldata = (hash: Hex, signature: Hex = "0x"): Hex =>
  encodeFunctionData({ abi: ABI, functionName: "isValidSignature", args: [word(hash, "hash"), signature] });

export const SIGNER_CALLDATA: Hex = SELECTOR_V3.signer;

/** Decode `signer()`'s return. Throws unless it is a well-formed 40-byte key, so a caller never trusts a short read. */
export function decodeSigner(data: Hex): { verifier: Address; key: Hex } {
  const [verifier, key] = decodeFunctionResult({ abi: ABI, functionName: "signer", data });
  if (size(key) !== KEY_BYTES || BigInt(key) === 0n) throw Error("signer() returned no 40-byte key.");
  return { verifier: verifier.toLowerCase() as Address, key: key.toLowerCase() as Hex };
}
