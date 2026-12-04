"use client";

// Keeps a one-line bar inside its width. The bar is tried at its fullest; while its content is
// wider than the bar, the next level of compaction is applied through `data-fit` (1: short labels,
// 2: drop the secondary items, 3: drop the optional ones, 4: drop the wordmark). CSS decides what each level hides, so
// the bar adapts to its real content (a long area name, a status chip, a browser zoom level) and
// not to a guessed window width. Once chosen for a width, a level is held: see `fit`.

import { useLayoutEffect } from "react";

export const FIT_LEVELS = 4;

/** Pass the bar element itself (keep it in state with `ref={setBar}`), so the fit starts whenever the bar mounts. */
export function useFitBar(bar: HTMLElement | null) {
  useLayoutEffect(() => {
    if (!bar) return;
    let frame = 0;
    // The layout is chosen once per bar width and then held. Content that arrives later (a chip
    // loading, a result) can only make the bar more compact, never less, so the bar does not
    // switch back and forth while the page works. A new width starts the choice again.
    let held = 0;
    let heldWidth = -1;
    const fit = () => {
      const width = bar.clientWidth;
      if (Math.abs(width - heldWidth) > 8) {
        held = 0;
        heldWidth = width;
      }
      let level = held;
      bar.dataset.fit = String(level);
      while (level < FIT_LEVELS && bar.scrollWidth > bar.clientWidth + 1) {
        level += 1;
        bar.dataset.fit = String(level);
      }
      held = level;
      bar.scrollLeft = 0;
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    };
    fit();
    const sizes = typeof ResizeObserver === "function" ? new ResizeObserver(schedule) : null;
    sizes?.observe(bar);
    // Content changes (a chip loading, an alert arriving) can widen the bar without resizing it.
    const content = new MutationObserver(schedule);
    content.observe(bar, { childList: true, subtree: true, characterData: true });
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      sizes?.disconnect();
      content.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [bar]);
}
