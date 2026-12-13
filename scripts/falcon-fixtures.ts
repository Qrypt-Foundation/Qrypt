// Regenerates contracts/falcon/test/fixtures/keccak_vectors.json from the wallet's own Falcon signer.
import { writeFileSync } from "node:fs";
import { keccak256, toBytes, toHex } from "viem";
import { falconFromSeed } from "@qpay/falcon";

const signer = falconFromSeed(toBytes(keccak256(toBytes("qrypt falcon fixture"))));
const vectors = Array.from({ length: 4 }, (_, i) => {
  const hash = keccak256(toBytes(`message ${i}`));
  return { hash, signature: toHex(signer.sign(toBytes(hash))) };
});
writeFileSync(
  new URL("../contracts/falcon/test/fixtures/keccak_vectors.json", import.meta.url),
  JSON.stringify({ pubkeyCoeffs: toHex(signer.publicKeyCoeffs), vectors }, null, 2) + "\n",
);
console.log(`wrote ${vectors.length} vectors`);
