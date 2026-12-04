// Accessibility settings of the phone that change how the app behaves.

import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";

/** True when the person asked the phone to reduce motion; screen transitions are then switched off. */
export function useReduceMotion(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled().then(setOn).catch(() => {});
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", setOn);
    return () => sub.remove();
  }, []);
  return on;
}

/** True while a screen reader is running. Press-and-hold controls then work as tap to start, tap to stop. */
export function useScreenReader(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    AccessibilityInfo.isScreenReaderEnabled().then(setOn).catch(() => {});
    const sub = AccessibilityInfo.addEventListener("screenReaderChanged", setOn);
    return () => sub.remove();
  }, []);
  return on;
}

export const announce = (text: string): void => AccessibilityInfo.announceForAccessibility(text);
