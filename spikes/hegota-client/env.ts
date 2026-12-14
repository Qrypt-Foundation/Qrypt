import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const here = dirname(fileURLToPath(import.meta.url));
export const cache = process.env.QRYPT_HEGOTA_CACHE ?? join(homedir(), ".cache", "qrypt-hegota-client");
export const python = join(cache, "execution-specs", ".venv", "bin", "python");
