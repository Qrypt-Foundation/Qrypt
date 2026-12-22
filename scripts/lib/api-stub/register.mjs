// Replaces @vercel/blob with ./blob.mjs in this process: node --import ./register.mjs
import { register } from "node:module";
register("./hooks.mjs", import.meta.url);
