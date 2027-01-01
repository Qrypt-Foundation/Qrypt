import { forNetwork } from "../../../packages/protocol/src/networks"
import { API_BASE } from "./site"

/** A request to Qrypt's own service, which has to know the network this build is for: an installed extension does not update itself. */
export const api = (path: string, init: Omit<RequestInit, "headers"> & { headers?: Record<string, string> } = {}) =>
  fetch(API_BASE + path, { ...init, headers: { ...init.headers, ...forNetwork } })
