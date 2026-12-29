import { cva, type VariantProps } from "class-variance-authority";
import type { ButtonHTMLAttributes } from "react";
import { cn } from "./cn";
import { useReadOnly, type Reads } from "./read-only";
import { Slot } from "./slot";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-1.5 rounded-md text-center text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:opacity-90",
        outline: "border border-border bg-card hover:bg-muted",
        ghost: "hover:bg-muted",
        danger: "bg-danger text-danger-foreground hover:opacity-90",
      },
      size: {
        // A height to start from: words that take two lines, on a phone or in
        // a longer language, make the button taller rather than leave its
        // frame. `h-fit`, where `auto` would stretch it to a taller neighbour.
        default: "h-fit min-h-9 px-4 py-1",
        sm: "h-fit min-h-8 px-3 py-1",
        xs: "h-fit min-h-7 px-2 py-1 text-xs",
        // An icon is the whole target: a row too narrow never squeezes it.
        icon: "h-8 w-8 shrink-0",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> &
  VariantProps<typeof buttonVariants> &
  Reads & {
    asChild?: boolean;
  };

export function Button({
  className,
  variant,
  size,
  asChild = false,
  type,
  reads,
  disabled,
  ...props
}: ButtonProps) {
  // A link drawn as a button goes somewhere and changes nothing.
  const off = useReadOnly(reads) && !asChild;
  const Comp = asChild ? Slot : "button";
  return (
    <Comp
      type={asChild ? undefined : (type ?? "button")}
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
      disabled={disabled || off || undefined}
    />
  );
}

export { buttonVariants };
