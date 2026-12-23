// For offline suites with several devices, tabs or accounts, and for the extension: one chain and one set of services
// (offline-chain.ts) that every page shares, and what a person does on those pages.
import { chromium, type BrowserContext, type Page } from "playwright";
import { PASSWORD, Chain, Services, choosePassword, opened, origin, serve } from "./offline-chain.ts";
import { confirmPhrase, readPhrase } from "./hegota-wallet-e2e.ts";

export const chain = new Chain();
export const services = new Services(chain);

/** One browser. Each `device` is a separate profile on the same chain. */
export async function launch() {
  const browser = await chromium.launch({ channel: "chromium", headless: true });
  const errors: string[] = [];
  /** `rewrite` changes a script before it runs, for a site built for another network. */
  async function device(opts: { rewrite?: (js: string) => string } = {}) {
    const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1280, height: 860 } });
    await serve(context, chain, services, errors, opts.rewrite);
    return context;
  }
  async function page(context: BrowserContext) {
    const p = await context.newPage();
    p.setDefaultTimeout(60_000);
    p.on("pageerror", (e) => errors.push(e.message));
    return p;
  }
  return { browser, device, page, errors };
}

export const button = (p: Page, name: string | RegExp) => p.getByRole("button", { name, exact: typeof name === "string" }).first();
export async function create(p: Page, url = origin + "/app") {
  await p.goto(url);
  await button(p, "Create a new wallet").click();
  const phrase = await readPhrase(p);
  await confirmPhrase(p, phrase);
  await choosePassword(p, "Create");
  const address = await opened(p);
  await p.getByText("100.00").first().waitFor();
  return { phrase, address };
}
/** Fills the restore dialog, however it was opened. */
export async function restoreIn(p: Page, phrase: string, password = PASSWORD) {
  await p.locator("#restore-phrase").fill(phrase);
  await p.getByRole("dialog").getByRole("button", { name: "Continue", exact: true }).click();
  await choosePassword(p, "Restore", password);
}
export async function unlock(p: Page, password = PASSWORD) {
  await p.locator("#unlock-password").fill(password);
  await button(p, "Unlock with password").click();
}
export const storage = (p: Page) =>
  p.evaluate(() => ({ local: Object.keys(localStorage).sort(), session: Object.keys(sessionStorage).sort() }));
