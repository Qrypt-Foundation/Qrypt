/**
 * The deterministic public test fixture: a published seed signs the canonical digest of a Hegotá transaction.
 * The seed is public, so the key is worthless outside tests. `tsx packages/lean/hegota/fixture.ts --write`
 * regenerates fixtures/qrypt-canonical.json; the tests rebuild it and require the same bytes.
 */
import { writeFileSync } from "node:fs";
import { bytesToHex, hexToBytes, keccak256, sha256, stringToHex, type Hex } from "viem";
import { decodeHegota, encodeHegota, hegotaHashes, type HegotaTx } from "../../protocol/src/hegota.ts";
import hashVectors from "../../../scripts/fixtures/hegota-hashes-58942c65b3.json" with { type: "json" };
import { LeanSphincs, paddedMessage, placeholderFrame, signHegota } from "./protocol.ts";

export const FIXTURE_LABEL = "qrypt/hegota/leansphincs/public-test-fixture/v1";
export const FIXTURE_SEED: Hex = keccak256(stringToHex(FIXTURE_LABEL));
export const FIXTURE_PATH = new URL("./fixtures/qrypt-canonical.json", import.meta.url);

/** The upstream `no-proofs` hash vector, with one leanSPHINCS proof frame in front. */
export function buildFixture() {
  const signer = new LeanSphincs(hexToBytes(FIXTURE_SEED));
  const base = decodeHegota(hashVectors.find((v) => v.name === "no-proofs")!.rawTransaction as Hex);
  const unsigned: HegotaTx = { ...base, frames: [placeholderFrame(signer), ...base.frames] };
  const tx = signHegota(unsigned, signer);
  const hashes = hegotaHashes(tx);
  const signature: Hex = `0x${tx.frames[0].data.slice(2 + 2 * (64 + 36))}`;
  return {
    signer,
    unsigned,
    tx,
    json: {
      description: "Public test key. Signs the canonical digest (signing hash) of a Hegotá frame transaction.",
      provenance: {
        executionSpecs: "58942c65b3f1e13b4fc513d5a0b0ab22455ae252",
        leanSphincs: "e03316dff00781c6e11a9ddaba15d3f6b63a87d5",
        profile: "standard (b = 10)",
        baseTransaction: "scripts/fixtures/hegota-hashes-58942c65b3.json#no-proofs",
      },
      seedLabel: FIXTURE_LABEL,
      seed: FIXTURE_SEED,
      publicKey: bytesToHex(signer.publicKey),
      key: keccak256(signer.publicKey),
      sigHash: hashes.sigHash,
      paddedMessage: bytesToHex(paddedMessage(hashes.sigHash)),
      signature,
      signatureSha256: sha256(signature),
      unsignedTransaction: encodeHegota(unsigned),
      rawTransaction: encodeHegota(tx),
      witnessHash: hashes.witnessHash,
      txHash: hashes.txHash,
    },
  };
}

if (process.argv.includes("--write")) {
  writeFileSync(FIXTURE_PATH, JSON.stringify(buildFixture().json, null, 2) + "\n");
  console.log("wrote", FIXTURE_PATH.pathname);
}
