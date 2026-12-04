// The HELIOS look, shared with the web app (web/app/globals.css, the `.v2` rules, and
// web/tailwind.config.ts): near-black ink, hairline borders, small-caps mono labels, one
// teal "signal" accent and tabular mono numbers. The site is dark only, so the app is too.
// Body text stays at a contrast of 7:1 or more against its background, for reading outdoors.

import { Platform, type TextStyle } from "react-native";

export interface Palette {
  /** Page background (ink-0). */
  bg: string;
  /** Panel background (ink-1). */
  card: string;
  /** Raised panel or pressed state (ink-2). */
  raised: string;
  /** Hairline border. */
  border: string;
  /** Stronger hairline, for inputs and hovered or chosen things. */
  borderStrong: string;
  text: string;
  muted: string;
  faint: string;
  primary: string;
  /** Signal at low alpha, for chosen chips and soft fills. */
  primarySoft: string;
  onPrimary: string;
  danger: string;
  onDanger: string;
  ok: string;
  warn: string;
  info: string;
  field: string;
}

const helios: Palette = {
  bg: "#06080b",
  card: "#0b0e13",
  raised: "#10141b",
  border: "rgba(255,255,255,0.08)",
  borderStrong: "rgba(255,255,255,0.18)",
  text: "#e6ebf1",
  muted: "#a3adbb",
  faint: "#808b9b",
  primary: "#5eead4",
  primarySoft: "rgba(94,234,212,0.10)",
  onPrimary: "#04110f",
  danger: "#f87171",
  onDanger: "#1a0505",
  ok: "#5eead4",
  warn: "#f5b83d",
  info: "#7dd3fc",
  field: "#0b0e13",
};

export const palette = helios;

/** Kept as a hook so screens read colours the same way if a light theme is added later. */
export function usePalette(): Palette {
  return helios;
}

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;
/** Smallest height and width of anything that can be pressed. */
export const TOUCH = 48;
/** The site's panels use a 6 px radius; buttons 4 px. */
export const radius = 6;
export const radiusSmall = 4;
export const font = { body: 16, small: 14, title: 28, heading: 18, label: 11, stat: 30 } as const;

/** Font families loaded in the root layout. Until they load, the system fonts are used. */
export const family = {
  regular: "Geist_400Regular",
  medium: "Geist_500Medium",
  semibold: "Geist_600SemiBold",
  bold: "Geist_700Bold",
  mono: "GeistMono_400Regular",
  monoMedium: "GeistMono_500Medium",
} as const;

/** The family that matches a weight, since custom fonts on phones do not synthesise weights. */
export function familyFor(weight: TextStyle["fontWeight"] | undefined): string {
  const w = typeof weight === "number" ? weight : weight === "bold" ? 700 : Number(weight ?? 400) || 400;
  if (w >= 700) return family.bold;
  if (w >= 600) return family.semibold;
  if (w >= 500) return family.medium;
  return family.regular;
}

/** The site's `.v2-label`: mono, small, wide-spaced capitals in the faint colour. */
export const labelText: TextStyle = {
  fontFamily: family.mono,
  fontSize: font.label,
  letterSpacing: 1.3,
  textTransform: "uppercase",
  color: helios.faint,
};

/** Numbers in mono with fixed-width digits, as on the site's stat tiles. */
export const numberText: TextStyle = {
  fontFamily: family.monoMedium,
  fontVariant: ["tabular-nums"],
  color: helios.text,
};

export const isWeb = Platform.OS === "web";
