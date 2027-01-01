import { NETWORK_HEADER, networkId } from "../../packages/protocol/src/networks.js"

/** For a page or an extension built for another network. */
export const MOVED_MESSAGE = "Qrypt has moved to a new network. Reload this page, or install the current extension from qrypt.money and remove the old one."
/** Devnet-1. Every client that names no network was built for it: extensions before 0.6.5, and pages that were open then. */
const UNNAMED = "702633016-7dac4ac0870055e4"
/**
 * Whether the page or extension that asks was built for another network than this service runs on. An installed extension does
 * not update itself and reads its own network directly, so it would set up an account here that it then shows as empty.
 */
export const fromElsewhere = (request: Request, here = networkId) => (request.headers.get(NETWORK_HEADER) ?? UNNAMED) !== here
