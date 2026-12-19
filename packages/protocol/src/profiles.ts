import { isHex, size, type Hex } from "viem";

function bytes(input: Hex, length: number) {
  if (!isHex(input) || input.length !== 2 + length * 2 || size(input) !== length) throw Error(`Expected ${length} bytes`);
  return input;
}

// An envelope revision and a signer revision can change independently.
export const daisugi = {
  id: "daisugi-devnet-0",
  label: "Daisugi",
  chainId: 701563864n,
  genesis: "0x3c3a46744395b7beae03e0f994ec80c46d1b8d7646aced7e7b0501dcded7765d",
  envelope: "8141-daisugi-signature-list-v1",
  faucet: "https://faucet.daisugi-devnet-0.ethpandaops.io/",
  explorer: "https://explorer.daisugi.fyi",
} as const;

export const daisugiLean = {
  id: "qrypt-lean-daisugi-7740-v2",
  network: daisugi,
  signer: "ethlib-f0e41b61-lean-7740",
  label: "leanSPHINCS",
  signatureBytes: 7740,
  accountTemplate: "0x3bcef2998c0ebda70119e086b7e8035b98a938431aeda5c39bcec74e3ebac569",
  verifierHash: "0xcb1899cf8beccc7a966a04de3bdff0f24a4b32d6368fcfbb8c4d139b10b17aa9",
  deployerHash: "0x2fa86add0aed31f33a762c9d88e807c475bd51d0f52bd0955754b2608f7e4989",
  message: (digest: Hex) => bytes(digest, 32),
  publicKey: (key: Hex) => bytes(key, 32),
  proof: (signature: Hex) => bytes(signature, 7740),
} as const;

// EIP-8141 master d2bd6d42 with EIPs #12932, #12973 and #12974 (open on 19 Dec), leanSPHINCS at lean-sphincs 27c690a4.
export const hegotaFixture = {
  id: "hegota-devnet-1-d2bd6d42",
  envelope: "8141-shake256-40-d2bd6d42",
  signer: "lean-sphincs-27c690a4",
  publicKeyBytes: 40,
  messageBytes: 40,
  signatureBytes: 6772,
  /** Signing requests per standard key, repeats and failures included. */
  signingLimit: 130_687,
} as const;

export function checkNetwork(network: { chainId: bigint; genesis: Hex }, chain: Hex, genesis: Hex) {
  if (BigInt(chain) !== network.chainId || genesis !== network.genesis)
    throw Error("Wrong network or genesis block. Signing disabled.");
}
