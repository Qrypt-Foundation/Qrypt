const stub = new URL("./blob.mjs", import.meta.url).href;
const api = new URL("../../../app/api/", import.meta.url).href;
/** `app/api/x.ts?instance=2` gets routes and helpers of its own, as another function instance would, and shares the store. */
export async function resolve(specifier, context, next) {
  if (specifier === "@vercel/blob") return { url: stub, shortCircuit: true };
  const found = await next(specifier, context);
  const instance = context.parentURL?.startsWith(api) && /[?&]instance=\w+/.exec(context.parentURL)?.[0].slice(1);
  return instance && found.url.startsWith(api) && !found.url.includes("instance=") ? { ...found, url: `${found.url}${found.url.includes("?") ? "&" : "?"}${instance}` } : found;
}
