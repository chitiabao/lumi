import type { ComponentProps } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-md border border-transparent font-medium transition-[background-color,color,border-color] disabled:cursor-default disabled:border-transparent disabled:bg-control disabled:text-disabled [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "border-primary-edge bg-primary text-primary-foreground enabled:hover:bg-primary-hover",
        secondary: "border-border bg-secondary text-secondary-foreground enabled:hover:bg-hover",
        outline: "border-input bg-control enabled:hover:bg-hover",
        ghost: "text-muted-foreground enabled:hover:bg-hover enabled:hover:text-heading data-[state=open]:bg-hover aria-pressed:bg-accent aria-pressed:text-accent-foreground",
        destructive: "text-destructive enabled:hover:bg-hover",
      },
      size: {
        default: "h-[var(--control-height)] px-3",
        sm: "h-[var(--control-height-sm)] px-2 text-xs",
        lg: "h-[var(--control-height-lg)] px-3.5",
        icon: "size-[var(--control-height)]",
        "icon-sm": "size-[var(--control-height-sm)]",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

function Button({ className, variant, size, asChild = false, type = "button", ...props }:
  ComponentProps<"button"> & VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Component = asChild ? Slot.Root : "button";
  return <Component data-slot="button" type={asChild ? undefined : type} className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}

export { Button, buttonVariants };
