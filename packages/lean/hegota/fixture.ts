/**
 * The deterministic public test fixture: a published seed signs the 40-byte signing hash (`wideSigHash`) of
 * EIP-8141's mixed-signature vector. The seed is public, so the key is worthless outside tests.
 * `tsx packages/lean/hegota/fixture.ts --write` regenerates fixtures/qrypt-public-key.json; the tests rebuild it and
 * require the same bytes.
 */
import { writeFileSync } from "node:fs";
import { bytesToHex, concat, hexToBytes, keccak256, sha256, stringToHex, toHex, type Hex } from "viem";
import mixed from "../../../scripts/fixtures/eip-8141-19ca3abf/mixed-signatures.json" with { type: "json" };
import { LeanSphincs, MSG_LEN, PK_LEN, signDigest } from "./protocol.ts";

export const FIXTURE_LABEL = "qrypt/hegota/leansphincs/public-test-fixture/v1";
export const FIXTURE_SEED: Hex = keccak256(stringToHex(FIXTURE_LABEL));
export const FIXTURE_PATH = new URL("./fixtures/qrypt-public-key.json", import.meta.url);

export function buildFixture() {
  const signer = new LeanSphincs(hexToBytes(FIXTURE_SEED));
  const publicKey = bytesToHex(signer.publicKey);
  const message = mixed.wideSigHash as Hex;
  const signature = signDigest(signer, message);
  return {
    signer,
    json: {
      description: "Public test key, standard profile. Signs the 40-byte signing hash of EIP-8141's mixed-signature vector.",
      provenance: {
        leanSphincs: "27c690a43fef4df2077002ab50bbbd0fd5c79f49",
        eips: "ethereum/EIPs 19ca3abf6cd6c1ded15cc53ac2dfc9f414987ab0, assets/eip-8141/mixed-signatures.json#wideSigHash",
        profile: "standard (b = 10)",
      },
      seedLabel: FIXTURE_LABEL,
      seed: FIXTURE_SEED,
      publicKey,
      message,
      signature,
      signatureSha256: sha256(signature),
      verifierInput: concat([toHex(PK_LEN, { size: 1 }), toHex(MSG_LEN, { size: 1 }), publicKey, message, signature]),
    },
  };
}

if (process.argv.includes("--write")) {
  writeFileSync(FIXTURE_PATH, JSON.stringify(buildFixture().json, null, 2) + "\n");
  console.log("wrote", FIXTURE_PATH.pathname);
}
