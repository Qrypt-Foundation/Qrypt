/** What the user reads when the browser has no room left. Nothing leaves the device before its record is written. */
export const STORAGE_FULL =
  "This browser has no room left to save Qrypt's data, so nothing was signed or sent. Free up space on this device, then try again. Do not clear Qrypt's data, because your wallet is in it."

/** `setItem`, with a full storage in words. */
export function keep(area: Storage, key: string, value: string) {
  try {
    area.setItem(key, value)
  } catch (e) {
    throw e instanceof DOMException && e.name === "QuotaExceededError"
      ? Error(STORAGE_FULL, { cause: e })
      : e
  }
}
