import * as React from "react"
import { cn } from "cn"

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "h-[var(--control-height-sm)] w-full min-w-0 rounded-md border border-input bg-control px-2 text-xs text-foreground transition-colors file:inline-flex file:border-0 file:bg-transparent file:text-xs file:font-medium file:text-foreground placeholder:text-muted-foreground enabled:hover:bg-hover focus-visible:border-ring disabled:cursor-not-allowed disabled:text-disabled aria-invalid:border-destructive",
        className
      )}
      {...props}
    />
  )
}

export { Input }
