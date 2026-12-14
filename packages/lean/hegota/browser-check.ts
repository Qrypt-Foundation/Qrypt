/**
 * Runs the signer and verifier with Node's browser-absent globals removed, as test.ts's child process. A Web Worker
 * has no Buffer, require or global. The tsx loader itself needs Buffer, so this script loads the modules first and
 * deletes the globals before any key generation, signing or verification runs. test.ts checks the import graph for
 * node: modules separately. Prints one JSON line of results for the parent test to compare.
 */
import fixture from "./fixtures/qrypt-canonical.json" with { type: "json" };

const { bytesToHex, hexToBytes, sha256 } = await import("viem");
const { LeanSphincs, verify, paddedMessage, leansphincsVerifier } = await import("./protocol.ts");
const { shake256 } = await import("./shake.ts");

const g = globalThis as Record<string, unknown>;
const removed = ["Buffer", "require", "global", "setImmediate"].map((name) => [name, g[name]] as const);
for (const [name] of removed) delete g[name];

const zero = new LeanSphincs(new Uint8Array(32));
const m = Uint8Array.from({ length: 36 }, (_, i) => i);
const zeroSig = zero.sign(m);
const signer = new LeanSphincs(hexToBytes(fixture.seed as `0x${string}`));
const fixtureSig = signer.sign(paddedMessage(fixture.sigHash as `0x${string}`));
const pk = hexToBytes(fixture.publicKey as `0x${string}`);
const result = {
  bufferGone: typeof g.Buffer === "undefined",
  shakeEmpty: bytesToHex(shake256(new Uint8Array(0), 32)),
  zeroPk: bytesToHex(zero.publicKey),
  zeroSig: sha256(zeroSig),
  zeroVerifies: verify(zero.publicKey, m, zeroSig),
  fixturePk: bytesToHex(signer.publicKey),
  fixtureSig: bytesToHex(fixtureSig),
  storedVerifies: verify(pk, hexToBytes(fixture.paddedMessage as `0x${string}`), hexToBytes(fixture.signature as `0x${string}`)),
  protocolVerifies: leansphincsVerifier(`${fixture.key}${fixture.sigHash.slice(2)}${fixture.publicKey.slice(2)}${fixture.signature.slice(2)}` as `0x${string}`),
};

// Put the globals back: tsx's parent-process channel needs Buffer at exit.
for (const [name, value] of removed) g[name] = value;
console.log(JSON.stringify(result));
