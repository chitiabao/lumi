"use client"

import * as React from "react"
import { cn } from "cn"
import { Label as LabelPrimitive } from "radix-ui"

function Label({
  className,
  ...props
}: React.ComponentProps<typeof LabelPrimitive.Root>) {
  return (
    <LabelPrimitive.Root
      data-slot="label"
      className={cn(
        "flex min-w-0 items-center gap-1.5 text-xs leading-snug font-medium text-muted-foreground select-none group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:text-disabled peer-disabled:cursor-not-allowed peer-disabled:text-disabled",
        className
      )}
      {...props}
    />
  )
}

export { Label }
