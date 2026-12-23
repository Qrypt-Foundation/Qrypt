/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_NODE_RPC?: string
  readonly VITE_ALT_RPC?: string
  readonly VITE_STOCK_RPC?: string
}

/** Filled by vite.config.ts from the reference client's report. */
declare const __MEASURED__: { paymentGas: number; prefixGas: number; repayUsdc: number; rotationGas: number }
