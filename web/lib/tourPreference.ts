"use client";

// Whether guided tours start by themselves. Kept in this browser, shared by every page.
import { useCallback, useEffect, useState } from "react";

const KEY = "helios-tours-off";
const EVENT = "helios-tours-changed";

export function toursOff(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function setToursOff(off: boolean) {
  try {
    if (off) localStorage.setItem(KEY, "1");
    else localStorage.removeItem(KEY);
  } catch {}
  try {
    window.dispatchEvent(new Event(EVENT));
  } catch {}
}

/** [tours are off, switch them]. Reads false until mounted, so server and first client render agree. */
export function useToursOff(): [boolean, (off: boolean) => void] {
  const [off, setOff] = useState(false);
  useEffect(() => {
    const read = () => setOff(toursOff());
    read();
    window.addEventListener(EVENT, read);
    window.addEventListener("storage", read);
    return () => {
      window.removeEventListener(EVENT, read);
      window.removeEventListener("storage", read);
    };
  }, []);
  const set = useCallback((v: boolean) => setToursOff(v), []);
  return [off, set];
}
