import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from "@/components/ui/item"
import { Skeleton } from "@/components/ui/skeleton"
import { TokenIcon } from "@/components/wallet/token-icon"
import { assetDecimals, assetKey, assetSymbol, type Asset } from "@/lib/assets"
import { units } from "@/lib/format"

/** Every asset the wallet knows, with its balance. */
export function AssetList({ assets, holdings }: { assets: Asset[]; holdings: Record<string, bigint | null> | null }) {
  return (
    <ItemGroup className="gap-2">
      {assets.map((a) => {
        const balance = holdings?.[assetKey(a)]
        return (
          <Item key={assetKey(a)} variant="muted" size="sm">
            <ItemMedia>
              <TokenIcon symbol={assetSymbol(a)} className="size-9 bg-background text-sm" />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{assetSymbol(a)}</ItemTitle>
              <ItemDescription className="font-mono text-xs">{a.kind === "eth" ? "Native" : `${a.address.slice(0, 8)}…${a.address.slice(-4)}`}</ItemDescription>
            </ItemContent>
            <ItemActions className="font-mono tabular-nums">
              {balance === null ? "Unavailable" : balance !== undefined ? units(balance, assetDecimals(a)) : <Skeleton className="h-4 w-12" />}
            </ItemActions>
          </Item>
        )
      })}
    </ItemGroup>
  )
}
