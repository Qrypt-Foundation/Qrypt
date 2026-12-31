import type { BuildOptions, BuildResult } from "esbuild"
export function bundle(app: string, names: string[], outdir: string, options?: BuildOptions): Promise<BuildResult>
