// Qrypt's Hegotá devnet-1 account: account v3 (v3.ts), its frame transactions (tx-v3.ts) and the sponsor policy
// (sponsor.ts). server.ts holds the auth check for Qrypt's own APIs. Browser-safe: no RPC, keys or broadcast.
export * from "./v3.js";
export * from "./tx-v3.js";
export {
  SPONSOR_MAX_FEE_WEI,
  SPONSOR_MAX_GAS,
  SPONSOR_MAX_TIP_WEI,
  StaleTransaction,
  checkSponsoredV3,
  checkStationV3,
  type Fundable,
  type SponsorPolicyV3,
  type Sponsorable,
  type StationPolicyV3,
} from "./sponsor.js";
export { feeGas, maxGas } from "../hegota.js";

/** The caller of every non-SENDER frame. */
export const FRAME_ENTRY_POINT = "0x00000000000000000000000000000000000000aa";
/** Arachnid's deterministic deployer runtime, for a check that `CREATE2_DEPLOYER` exists before onboarding. */
export { CREATE2_DEPLOYER_RUNTIME } from "../create2.js";
