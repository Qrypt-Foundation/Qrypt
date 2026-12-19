import type { ComponentProps } from "react"
import { Badge } from "@/components/ui/badge"

/** Marks the product as a developer preview wherever the brand sits: the app header and the landing nav. */
export function DeveloperPreview({ className, ...props }: ComponentProps<typeof Badge>) {
  return (
    <Badge
      variant="secondary"
      title="Developer preview. Test assets only, not audited."
      className={className}
      {...props}
    >
      Developer preview
    </Badge>
  )
}
