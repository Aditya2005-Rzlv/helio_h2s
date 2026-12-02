"use client";

// Skip links: the first things in the Tab order, hidden until one has keyboard focus. Each moves
// focus to a region of the workspace, so a keyboard user does not have to cross the whole command
// bar and the map controls to reach the plan.
//
// The targets must exist in the page with these ids (see SKIP_TARGETS). A target that is not a
// link, button or field needs tabIndex={-1} to be able to take focus.

import type { MouseEvent } from "react";
import { MAP_SUMMARY_ID } from "./MapSummary";

export const SKIP_TARGETS = { plan: "workspace-plan", results: "workspace-results", map: MAP_SUMMARY_ID } as const;

export interface SkipLink {
  /** id of the element to move to. */
  target: string;
  label: string;
  /** Run before focus moves, e.g. to switch to the tab that holds the target. */
  before?: () => void;
}

export const DEFAULT_SKIP_LINKS: SkipLink[] = [
  { target: SKIP_TARGETS.plan, label: "Skip to the plan" },
  { target: SKIP_TARGETS.results, label: "Skip to the results" },
  { target: SKIP_TARGETS.map, label: "Skip to the map description" },
];

export default function SkipLinks({ links = DEFAULT_SKIP_LINKS }: { links?: SkipLink[] }) {
  const go = (e: MouseEvent<HTMLAnchorElement>, link: SkipLink) => {
    link.before?.();
    // Wait a frame so a tab switched by `before` has rendered its panel.
    const focus = () => {
      const el = document.getElementById(link.target);
      if (!el) return;
      if (!el.hasAttribute("tabindex") && !/^(A|BUTTON|INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) el.setAttribute("tabindex", "-1");
      el.focus();
      el.scrollIntoView({ block: "start" });
    };
    e.preventDefault();
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => requestAnimationFrame(focus));
    else focus();
  };
  return (
    <nav aria-label="Skip links" className="contents">
      {links.map((l) => (
        <a
          key={l.target}
          href={`#${l.target}`}
          onClick={(e) => go(e, l)}
          className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[100] focus:rounded-[4px] focus:bg-signal-300 focus:px-3 focus:py-2 focus:text-[13px] focus:font-semibold focus:text-ink-0"
        >
          {l.label}
        </a>
      ))}
    </nav>
  );
}
