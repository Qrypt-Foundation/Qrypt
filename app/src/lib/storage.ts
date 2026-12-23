/** What the user reads when the browser has no room left. Nothing leaves the device before its record is written. */
export const STORAGE_FULL =
  "This browser has no storage left for Qrypt, so nothing was signed or sent. Delete data of sites you do not need in the browser settings, not Qrypt's, then try again."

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
