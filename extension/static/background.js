// The wallet's background worker. Reads go to the node; approvals open the extension's own approval window, which
// uses the Hegotá vault and answers over internal messages.
// The double-underscore tokens below are filled from packages/protocol/src/networks.json when the extension is built.
const RPC = "__QRYPT_RPC__"
const CHAIN_ID_HEX = "__QRYPT_CHAIN_ID_HEX__"
const APPROVAL = new Set(["eth_requestAccounts", "eth_sendTransaction", "personal_sign", "eth_signTypedData_v4"])
const REJECTED = { code: 4001, message: "User rejected the request." }

/** rid -> { resolve, windowId }. The request lives in session storage, so the approval window can fetch it by rid. */
const waiting = new Map()

/** origin -> account, one list per network (app/src/lib/connect/sites.ts), so a new network starts with no site connected. */
const CONNECTED = "connected.__QRYPT_PROFILE__"
const connectedSites = async () => (await chrome.storage.local.get(CONNECTED))[CONNECTED] ?? {}

async function read(method, params) {
  const res = await fetch(RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  })
  const body = await res.json()
  return body.error ? { error: body.error } : { result: body.result }
}

async function approve(origin, method, params) {
  const rid = crypto.randomUUID()
  await chrome.storage.session.set({ [`req:${rid}`]: { id: rid, origin, method, params } })
  const url = chrome.runtime.getURL(`approve.html?rid=${rid}`)
  const win = await chrome.windows.create({ url, type: "popup", width: 420, height: 680 })
  const reply = await new Promise((resolve) => waiting.set(rid, { resolve, windowId: win.id }))
  await chrome.storage.session.remove(`req:${rid}`)
  if (method === "eth_requestAccounts" && reply.result?.[0]) {
    await chrome.storage.local.set({ [CONNECTED]: { ...(await connectedSites()), [origin]: reply.result[0] } })
  }
  return reply
}

async function handle(origin, method, params) {
  if (method === "eth_chainId") return { result: CHAIN_ID_HEX }
  if (method === "net_version") return { result: "__QRYPT_CHAIN_ID__" }
  if (method === "eth_accounts") {
    const account = (await connectedSites())[origin]
    return { result: account ? [account] : [] }
  }
  if (method === "wallet_switchEthereumChain") {
    return params?.[0]?.chainId?.toLowerCase() === CHAIN_ID_HEX
      ? { result: null }
      : { error: { code: 4902, message: "Qrypt only runs on __QRYPT_NETWORK_LABEL__ (chain __QRYPT_CHAIN_ID__)." } }
  }
  if (APPROVAL.has(method)) return approve(origin, method, params)
  if (["eth_blockNumber", "eth_getBalance", "eth_getCode", "eth_getTransactionCount", "eth_getTransactionByHash", "eth_getTransactionReceipt", "eth_getBlockByNumber", "eth_gasPrice", "eth_maxPriorityFeePerGas", "eth_estimateGas", "eth_getStorageAt", "eth_call"].includes(method)) return read(method, params)
  return { error: { code: 4200, message: "Unsupported Hegotá RPC method." } }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "qrypt-rpc") return
  const origin = new URL(port.sender.url).origin
  port.onMessage.addListener(async ({ method, params }) => {
    let reply
    try {
      reply = await handle(origin, method, params ?? [])
    } catch (e) {
      reply = { error: { code: -32603, message: String(e?.message ?? e) } }
    }
    try {
      port.postMessage(reply)
    } catch {
      // The tab went away while the user decided.
    }
  })
})

// Only the extension's own pages can send these (no externally_connectable), so the approval window is trusted.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL("approve.html"))) return
  if (msg?.type === "qrypt:get") {
    chrome.storage.session.get(`req:${msg.rid}`).then((s) => sendResponse({ request: s[`req:${msg.rid}`] }))
    return true
  }
  if (msg?.type === "qrypt:respond") {
    const w = waiting.get(msg.rid)
    waiting.delete(msg.rid)
    w?.resolve("error" in msg.response ? { error: msg.response.error } : { result: msg.response.result })
    sendResponse({ ok: !!w })
  }
})

chrome.windows.onRemoved.addListener((windowId) => {
  for (const [rid, w] of waiting) {
    if (w.windowId === windowId) {
      waiting.delete(rid)
      w.resolve({ error: REJECTED })
    }
  }
})

// Session and timing must match app/src/lib/vault/core.ts. Every vault (one per account, plus the older ones) keeps its
// unlocked key in chrome.storage.session under a key ending in ".session"; stale ones are dropped here.
const AUTO_LOCK_MS = 15 * 60 * 1000

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === "install") chrome.tabs.create({ url: chrome.runtime.getURL("wallet.html") })
})

chrome.alarms.create("autolock", { periodInMinutes: 1 })
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== "autolock") return
  const all = await chrome.storage.session.get(null)
  const stale = Object.keys(all).filter(
    (key) => key.endsWith(".session") && Date.now() - (all[key]?.lastActive ?? 0) >= AUTO_LOCK_MS,
  )
  if (stale.length) await chrome.storage.session.remove(stale)
})
