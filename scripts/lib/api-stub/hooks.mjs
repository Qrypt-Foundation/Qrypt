const stub = new URL("./blob.mjs", import.meta.url).href;
/** With `API_BUNDLE`, a directory's URL, the API's modules come from there, bundled as they are for Vercel (scripts/check-api.ts). */
const bundled = process.env.API_BUNDLE;
const api = bundled ? `${bundled}/` : new URL("../../../app/api/", import.meta.url).href;
/** `app/api/x.ts?instance=2` gets routes and helpers of its own, as another function instance would, and shares the store. */
export async function resolve(specifier, context, next) {
  if (specifier === "@vercel/blob") return { url: stub, shortCircuit: true };
  const [, name, query = ""] = (bundled && /\/app\/api\/([\w-]+)\.ts(\?.*)?$/.exec(specifier)) || [];
  if (name) return { url: `${api}${name}.mjs${query}`, shortCircuit: true };
  const found = await next(specifier, context);
  const instance = context.parentURL?.startsWith(api) && /[?&]instance=\w+/.exec(context.parentURL)?.[0].slice(1);
  return instance && found.url.startsWith(api) && !found.url.includes("instance=") ? { ...found, url: `${found.url}${found.url.includes("?") ? "&" : "?"}${instance}` } : found;
}
