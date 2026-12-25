"use client"

import * as React from "react"
import { cn } from "cn"
import { Progress as ProgressPrimitive } from "radix-ui"

function Progress({
  className,
  color,
  max = 100,
  style,
  value,
  ...props
}: React.ComponentProps<typeof ProgressPrimitive.Root>) {
  const limit = max > 0 ? max : 100
  const percentage =
    value != null && value >= 0 && value <= limit ? (value / limit) * 100 : 0
  const progressStyle: React.CSSProperties & { "--progress-color"?: string } = {
    "--progress-color": color,
    ...style,
  }

  return (
    <ProgressPrimitive.Root
      data-slot="progress"
      className={cn(
        "relative h-1.5 w-full overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--progress-color,var(--primary))_18%,var(--control))]",
        className
      )}
      max={max}
      style={progressStyle}
      value={value}
      {...props}
    >
      <ProgressPrimitive.Indicator
        data-slot="progress-indicator"
        className="h-full rounded-full bg-[color:var(--progress-color,var(--primary))] motion-safe:transition-[width]"
        style={{ width: `${percentage}%` }}
      />
    </ProgressPrimitive.Root>
  )
}

export { Progress }
