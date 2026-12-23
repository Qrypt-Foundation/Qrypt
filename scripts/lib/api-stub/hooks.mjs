const stub = new URL("./blob.mjs", import.meta.url).href;
export const resolve = (specifier, context, next) => (specifier === "@vercel/blob" ? { url: stub, shortCircuit: true } : next(specifier, context));
