// The tree hashes of EIP-8141 at b02c5f5f. node_modules/.bin/tsx --test packages/protocol/src/hegota-tree-hash.test.ts
// `scripts/check-tree-hash.ts` compares the module with the EIP's Python on random transactions.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { concat, slice, toHex, type Hex } from "viem";
import fixture from "../../../scripts/fixtures/eip-8141-b02c5f5f-tree-hash.json" with { type: "json" };
import { decodeClaim, decodeHegota, encodeClaim } from "./hegota.js";
import {
  payloadHash,
  payloadRoot,
  proofRoot,
  proofsRoot,
  sigHash,
  sigHash40,
  signingPreimage,
  txHash,
  txRoot,
  type TreeHashFrame,
  type TreeHashTx,
} from "./hegota-tree-hash.js";

/** The wire format is unchanged, so devnet-1's decoder reads the vectors. */
function decode(raw: string): TreeHashTx {
  const tx = decodeHegota(raw as Hex);
  const frames = tx.frames.map((f) => {
    assert.ok(f.target, "the vectors have no empty target");
    return { ...f, target: f.target };
  });
  return { ...tx, nonceKeys: [], frames };
}
const proofs = (tx: TreeHashTx) => tx.frames.filter((f) => f.mode === 3).map((f) => decodeClaim(f.data).proof);

interface Vector {
  rawTransaction: string;
  signingPreimage: string;
  sigHash: string;
  wideSigHash: string;
  txHash: string;
  payloadHash: string;
}
function checkVector(v: Vector) {
  const tx = decode(v.rawTransaction);
  assert.equal(signingPreimage(tx), v.signingPreimage);
  assert.equal(signingPreimage(tx), concat(["0x81", payloadRoot(tx), "0x06000008", toHex(new Uint8Array(36))]));
  assert.equal(sigHash40(tx), v.wideSigHash);
  assert.equal(sigHash(tx), v.sigHash);
  assert.equal(txHash(tx), v.txHash);
  assert.equal(payloadHash(tx), v.payloadHash);
  return tx;
}

describe("the EIP's vectors", () => {
  it("has all 12 transactions", () => assert.equal(fixture.vectors.length, 12));
  for (const v of fixture.vectors) {
    it(v.name, () => {
      const tx = checkVector(v);
      assert.deepEqual(proofs(tx).map(proofRoot), v.proofRoots);
      assert.equal(proofsRoot(tx), v.proofsRoot);
      assert.equal(txRoot(tx), v.txRoot);
    });
  }
  it("mixed-signatures", () => {
    const v = fixture.mixedSignatures;
    const tx = checkVector(v);
    // A zero `msg` stands for the signature hash of its length.
    const resolved = tx.frames
      .filter((f) => f.mode === 3)
      .map((f) => {
        const { key, msg, claim } = decodeClaim(f.data);
        assert.match(msg, /^0x(00)+$/);
        return concat([slice(claim, 0, 2), key, slice(sigHash40(tx), 0, (msg.length - 2) / 2)]);
      });
    assert.deepEqual(resolved, v.resolvedClaims);
  });
});

const address = (byte: number) => toHex(new Uint8Array(20).fill(byte));
const bytes = (length: number, byte = 0xab) => toHex(new Uint8Array(length).fill(byte));
const plainFrame = (over: Partial<TreeHashFrame> = {}): TreeHashFrame => ({
  mode: 2,
  flags: 0,
  target: address(0x22),
  execution: 50_000n,
  state: 1_000n,
  value: 7n,
  data: bytes(4),
  ...over,
});
const proofFrame = (key: number, msg: number, proof: Hex): TreeHashFrame =>
  plainFrame({
    mode: 3,
    state: 0n,
    value: 0n,
    data: concat([encodeClaim({ key: bytes(40, key), msg: bytes(40, msg) }), proof]),
  });
const baseTx = (over: Partial<TreeHashTx> = {}): TreeHashTx => ({
  chainId: 1337n,
  nonceKeys: [5n],
  nonce: 9n,
  sender: address(0x11),
  frames: [proofFrame(1, 0, bytes(100)), proofFrame(2, 0, bytes(100)), plainFrame({ mode: 1, flags: 3 }), plainFrame()],
  maxFee: 1_000n,
  priorityFee: 10n,
  blobs: [bytes(32, 1), bytes(32, 2)],
  ...over,
});
const withFrame = (tx: TreeHashTx, i: number, over: Partial<TreeHashFrame>): TreeHashTx => ({
  ...tx,
  frames: tx.frames.map((f, at) => (at === i ? { ...f, ...over } : f)),
});
const all = (tx: TreeHashTx) => [payloadRoot(tx), sigHash40(tx), sigHash(tx), txRoot(tx), payloadHash(tx)];
/** Every hash of every transaction differs from every hash of the same kind of the others. */
function assertDistinct(txs: TreeHashTx[]) {
  const hashes = txs.map(all);
  for (let kind = 0; kind < hashes[0].length; kind++) {
    assert.equal(new Set(hashes.map((h) => h[kind])).size, txs.length, `kind ${kind}`);
  }
}

describe("structure", () => {
  const base = baseTx();

  it("changes with each field of the transaction", () => {
    assertDistinct([
      base,
      baseTx({ chainId: 1338n }),
      baseTx({ nonceKeys: [6n] }),
      baseTx({ nonceKeys: [] }),
      baseTx({ nonceKeys: [5n, 0n] }),
      baseTx({ nonce: 10n }),
      baseTx({ sender: address(0x12) }),
      baseTx({ maxFee: 1_001n }),
      baseTx({ priorityFee: 11n }),
      baseTx({ maxFee: 10n, priorityFee: 1_000n }),
      baseTx({ blobs: [bytes(32, 1)] }),
      baseTx({ blobs: [bytes(32, 2), bytes(32, 1)] }),
      baseTx({ frames: base.frames.slice(0, -1) }),
      baseTx({ frames: [...base.frames, plainFrame()] }),
      baseTx({ frames: [base.frames[0], base.frames[1], base.frames[3], base.frames[2]] }),
    ]);
  });

  it("changes with each field of each frame", () => {
    const changes: ((f: TreeHashFrame) => Partial<TreeHashFrame>)[] = [
      (f) => ({ mode: f.mode === 0 ? 1 : 0 }),
      (f) => ({ flags: f.flags ^ 4 }),
      () => ({ target: address(0x23) }),
      (f) => ({ execution: f.execution + 1n }),
      (f) => ({ state: f.state + 1n }),
      (f) => ({ execution: f.state, state: f.execution }),
      (f) => ({ value: f.value + 1n }),
      (f) => ({ data: concat([f.data, "0x00"]) }),
    ];
    assertDistinct([base, ...base.frames.flatMap((f, i) => changes.map((c) => withFrame(base, i, c(f))))]);
  });

  it("signs the claim and the proof's length, not the proof's bytes", () => {
    const proof = bytes(100);
    const other = concat([slice(proof, 0, 99), "0x00"]);
    const swapped = withFrame(base, 0, { data: proofFrame(1, 0, other).data });
    for (const hashOf of [payloadRoot, signingPreimage, sigHash40, sigHash, txHash]) assert.equal(hashOf(swapped), hashOf(base));
    for (const hashOf of [proofsRoot, txRoot, payloadHash]) assert.notEqual(hashOf(swapped), hashOf(base));
    assertDistinct([
      base,
      withFrame(base, 0, { data: proofFrame(1, 0, bytes(99)).data }),
      withFrame(base, 0, { data: proofFrame(1, 0, bytes(101)).data }),
      withFrame(base, 0, { data: proofFrame(1, 0, "0x").data }),
      withFrame(base, 0, { data: proofFrame(3, 0, proof).data }),
      withFrame(base, 0, { data: proofFrame(1, 4, proof).data }),
    ]);
  });

  // The roots below were computed with the EIP's frame_tx_hashes.py at b02c5f5f, not with this module.
  const grown = (frames: TreeHashFrame[]) => baseTx({ nonceKeys: [], blobs: [], frames });
  const manyFrames = (n: number) => grown(Array.from({ length: n }, (_, i) => plainFrame({ value: BigInt(i) })));
  const longData = (n: number) => grown([plainFrame({ data: bytes(n) })]);
  const manyProofs = (n: number) => grown(Array.from({ length: n }, (_, i) => proofFrame(i + 1, 0, bytes(i))));

  it("covers the last frame past 1, 5, 21 and 85 frames", () => {
    const expected = {
      2: "0xb9fff68aec087c59c5d950b854c08dc3dab070f9cbe661a58313a09835c28255891509889341850f",
      6: "0x69d183618ecdf9a14a99a0416a4c22bbce96fd51a460782ac86bb1b53c29a356aca401b7bd3b2e5a",
      22: "0x4f92b6f98dd2f993a2bd762b1df61b0daad7f6de248222c7c7bb9becfdf194bc11c227d9abeac320",
      86: "0x4a6f5673891dfff3400bba89687092754a87c2c4a11cb317c68431c94f0169c82a41cf75f52a1ec8",
    };
    for (const [count, root] of Object.entries(expected)) {
      const n = Number(count);
      assert.equal(txRoot(manyFrames(n)), root, `${n} frames`);
      assertDistinct([manyFrames(n - 1), manyFrames(n), withFrame(manyFrames(n), n - 1, { value: 1_000n })]);
    }
  });

  it("covers the last byte of data past 1, 5, 21 and 85 chunks of 40 bytes", () => {
    const expected = {
      41: "0xe114de8a085405d47702f2bd1bd0a4f76e141a2e7d33e4a5cbda7b8833074516af22bfec95419935",
      201: "0x8e670846f500fbcfd7b891115da0639e2c743e1b09e54e4c5e1ad8daf5fca3597fa54a20ec163150",
      841: "0xf28c30be3cc2b5595ed8e8d6e97ef0a88c31c606a5830e81dc2d472232dde34da3f588ce504e8c88",
      3401: "0x0d1fe587510a6bc8c79715728bb25a2e318bbb56c634c69c9ae65f42887ec3506501eed5f04ddefe",
    };
    for (const [length, root] of Object.entries(expected)) {
      const n = Number(length);
      assert.equal(txRoot(longData(n)), root, `${n} bytes`);
      const changed = withFrame(longData(n), 0, { data: concat([bytes(n - 1), "0x00"]) });
      assertDistinct([longData(n - 1), longData(n), changed]);
    }
  });

  it("covers the last proof past 1, 5 and 21 proofs", () => {
    const expected = {
      2: "0x4bfadd208772eed4eedea688145fe85d7600a56cd2bb8c81c06d4420061844d7b6f26911a55024a9",
      6: "0x9c0bd2347cde706ed74ab2c86638c78afc59b2caddc10c75b8c02313bb60df81ac56e1564f767628",
      22: "0x39e355a7dd15f45ec7e5838df7f8abd8074ee58550074c91e6415f9b6894c349130883ffb7c36669",
    };
    for (const [count, root] of Object.entries(expected)) {
      const n = Number(count);
      const tx = manyProofs(n);
      assert.equal(txRoot(tx), root, `${n} proofs`);
      const changed = withFrame(tx, n - 1, { data: proofFrame(n, 0, bytes(n - 1, 0xcd)).data });
      assert.equal(sigHash40(changed), sigHash40(tx));
      assert.notEqual(txRoot(changed), txRoot(tx));
    }
  });
});

describe("refuses input outside the types", () => {
  const frame = (over: Partial<TreeHashFrame>) => withFrame(baseTx(), 3, over);
  const cases: [string, TreeHashTx, RegExp][] = [
    ["empty target", frame({ target: "0x" }), /frame 3 target: 20 bytes/],
    ["no target", frame({ target: null as unknown as Hex }), /frame 3 target/],
    ["long target", frame({ target: bytes(21) }), /frame 3 target/],
    ["mode", frame({ mode: 256 }), /frame 3 mode: uint8/],
    ["fractional mode", frame({ mode: 1.5 }), /mode/],
    ["flags", frame({ flags: -1 }), /flags: uint8/],
    ["execution gas", frame({ execution: 1n << 64n }), /execution gas: uint64/],
    ["state gas", frame({ state: -1n }), /state gas: uint64/],
    ["value", frame({ value: 1n << 256n }), /value: uint256/],
    ["odd data", frame({ data: "0xabc" }), /data: bytes/],
    ["short claim", withFrame(baseTx(), 0, { data: "0x2828" }), /proof claim/],
    ["chain ID", baseTx({ chainId: 1n << 256n }), /chain ID: uint256/],
    ["nonce key", baseTx({ nonceKeys: [-1n] }), /nonce key: uint256/],
    ["nonce", baseTx({ nonce: 1n << 64n }), /nonce: uint64/],
    ["number for a bigint", baseTx({ nonce: 1 as unknown as bigint }), /nonce: uint64/],
    ["sender", baseTx({ sender: bytes(19) }), /sender: 20 bytes/],
    ["max fee", baseTx({ maxFee: 1n << 128n }), /max fee: uint128/],
    ["priority fee", baseTx({ priorityFee: 1n << 128n }), /priority fee: uint128/],
    ["blob hash", baseTx({ blobs: [bytes(31)] }), /blob hash: 32 bytes/],
  ];
  for (const [name, tx, message] of cases) {
    it(name, () => {
      for (const hashOf of [payloadRoot, sigHash, txRoot]) assert.throws(() => hashOf(tx), message);
    });
  }
  it("takes the largest value of each width", () => {
    const max = (bits: bigint) => (1n << bits) - 1n;
    const tx = baseTx({ chainId: max(256n), nonce: max(64n), maxFee: max(128n), priorityFee: max(128n) });
    assert.doesNotThrow(() => txRoot(withFrame(tx, 3, { mode: 255, flags: 255, execution: max(64n), value: max(256n) })));
  });
});
