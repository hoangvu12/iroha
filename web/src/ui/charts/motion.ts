import { useMemo } from "react";
import type { Transition } from "motion/react";
import { useMediaQuery } from "@/lib/media";
import { durationOf, easingOf } from "@/ui/motion";

const REDUCE = "(prefers-reduced-motion: reduce)";

function cubic(css: string): [number, number, number, number] | undefined {
  const m = css.match(/cubic-bezier\(([^)]+)\)/);
  const n = m?.[1].split(",").map(Number);
  return n && n.length === 4 && n.every(Number.isFinite) ? (n as [number, number, number, number]) : undefined;
}

export type ChartMotion = {
  reduced: boolean;
  /** First load: bars grow and lines draw, all at once. Under reduced motion, a plain fade. */
  enter: Transition;
  enterMs: number;
  /** Later data: bars and lines move to it without growing again. Nothing moves under reduced motion. */
  morph: Transition;
};

export function useChartMotion(): ChartMotion {
  const reduced = useMediaQuery(REDUCE);
  return useMemo(() => {
    const ease = cubic(easingOf("--ease-out")) ?? [0.23, 1, 0.32, 1];
    const enterMs = reduced ? durationOf("--duration-fade") || 150 : durationOf("--duration-chart-in") || 300;
    const morphMs = reduced ? 0 : durationOf("--duration-chart-morph");
    return {
      reduced,
      enterMs,
      enter: { duration: enterMs / 1000, ease },
      morph: { duration: morphMs / 1000, ease },
    };
  }, [reduced]);
}
