import { useState, type ReactNode } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@ui-sdk/react/popover";
import { cn } from "./cn";
import { popupClass } from "./popup";

/** A value with a dotted underline that opens a card explaining it, on hover, keyboard focus and tap. The card holds no controls. */
export function InfoCard({
  children,
  card,
  label,
  className,
  cardClassName,
  align = "end",
}: {
  children: ReactNode;
  card: ReactNode;
  label: string;
  className?: string;
  cardClassName?: string;
  align?: "start" | "center" | "end";
}) {
  const [open, setOpen] = useState<false | "focus" | true>(false);
  return (
    <Popover open={!!open} onOpenChange={(o) => setOpen(o)} openOnHover delay={150} closeDelay={100}>
      <PopoverTrigger
        aria-label={label}
        onFocus={(e) => {
          if (e.currentTarget.matches(":focus-visible")) setOpen("focus");
        }}
        onBlur={() => setOpen((o) => (o === "focus" ? false : o))}
        className={cn(
          "tabular rounded-sm underline decoration-dotted decoration-fg-subtle underline-offset-[3px] hover:decoration-fg data-open:decoration-fg",
          className,
        )}
      >
        {children}
      </PopoverTrigger>
      <PopoverContent initialFocus="none" finalFocus="none" side="bottom" align={align} sideOffset={6} collisionPadding={8} className={cn(popupClass, "w-80 p-0 text-[13px]", cardClassName)}>
        {card}
      </PopoverContent>
    </Popover>
  );
}
