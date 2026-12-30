const stub = new URL("./blob.mjs", import.meta.url).href;
/** With `API_BUNDLE`, a directory's URL, the API's modules come from there, bundled as they are for Vercel (scripts/check-api.ts). */
const bundled = process.env.API_BUNDLE;
export const resolve = (specifier, context, next) => {
  if (specifier === "@vercel/blob") return { url: stub, shortCircuit: true };
  const name = bundled && /\/app\/api\/([\w-]+)\.ts$/.exec(specifier)?.[1];
  return name ? { url: `${bundled}/${name}.mjs`, shortCircuit: true } : next(specifier, context);
};
