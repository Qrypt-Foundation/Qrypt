import { network } from "../../../../packages/protocol/src/networks"

/**
 * Storage prefix, Web Lock and recovery namespace of the Hegotá wallet: one per network and signer, so moving to another
 * network opens as a new wallet and leaves the old network's data where it was (ADR 0001).
 */
export const profile = `qrypt-hegota-${network.name}-lean160-v1`
