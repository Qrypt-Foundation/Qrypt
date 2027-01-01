import { networkId } from "../../../../packages/protocol/src/networks"

/**
 * Storage prefix, Web Lock and recovery namespace of the Hegotá wallet: one per chain id, genesis and signer. A network
 * that relaunches, even under its old name, opens as a new wallet and leaves the earlier data where it was (ADR 0001).
 */
export const profile = `qrypt-hegota-${networkId}-lean160-v1`
