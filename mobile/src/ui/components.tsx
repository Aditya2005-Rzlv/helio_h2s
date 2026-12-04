// Shared building blocks, styled like the HELIOS web app: hairline panels with signal corner
// ticks, mono small-caps labels, mono stat numbers and a teal accent. Every pressable has a role,
// a label and a target of at least 48 pt; state is always given in words or a symbol, never by
// colour alone.

import React from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type RefreshControlProps,
  type StyleProp,
  type TextInputProps,
  type TextProps,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { TOUCH, family, familyFor, font, labelText, numberText, palette as c, radius, radiusSmall, space, type Palette } from "./theme";

export type IconName = React.ComponentProps<typeof Ionicons>["name"];

// ---- Brand -------------------------------------------------------------------------------------

/** The site's wordmark: a ringed signal dot, HELIOS in spaced mono, and a small tag. */
export function Wordmark({ tag = "FIELD" }: { tag?: string }) {
  return (
    <View style={styles.wordmark} accessible accessibilityRole="header" accessibilityLabel="HELIOS Field">
      <View style={styles.markRing}>
        <View style={styles.markDot} />
      </View>
      <Text style={styles.markText}>HELIOS</Text>
      <Text style={styles.markTag}>{tag}</Text>
    </View>
  );
}

function SettingsButton() {
  const router = useRouter();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Settings"
      accessibilityHint="Language, place and server address"
      onPress={() => router.push("/settings")}
      hitSlop={8}
      style={({ pressed }) => [styles.iconButton, pressed && { backgroundColor: c.raised }]}
    >
      <Ionicons name="options-outline" size={20} color={c.muted} />
    </Pressable>
  );
}

/** Top of every tab: wordmark bar, then a mono eyebrow, a large title and one line of intro. */
export function ScreenHeader({ eyebrow, title, intro, right }: { eyebrow?: string; title: string; intro?: string; right?: React.ReactNode }) {
  return (
    <View style={{ gap: space.lg }}>
      <View style={styles.topBar}>
        <Wordmark />
        {right ?? <SettingsButton />}
      </View>
      <View style={{ gap: space.sm }}>
        {eyebrow ? <Label tone="signal">{eyebrow}</Label> : null}
        <Text accessibilityRole="header" style={styles.title}>
          {title}
        </Text>
        {intro ? <Text style={styles.intro}>{intro}</Text> : null}
      </View>
    </View>
  );
}

interface ScreenProps {
  children: React.ReactNode;
  refreshControl?: React.ReactElement<RefreshControlProps>;
  /** When given, the screen opens with the HELIOS header. Stack screens leave it out. */
  title?: string;
  eyebrow?: string;
  intro?: string;
  /** Tab screens draw under the status bar; stack screens have a native header above them. */
  edges?: ("top" | "left" | "right" | "bottom")[];
}

export function Screen({ children, refreshControl, title, eyebrow, intro, edges }: ScreenProps) {
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={edges ?? (title ? ["top", "left", "right"] : ["left", "right"])}>
      <ScrollView contentContainerStyle={styles.screen} keyboardShouldPersistTaps="handled" refreshControl={refreshControl} style={{ backgroundColor: c.bg }}>
        {title ? <ScreenHeader eyebrow={eyebrow} title={title} intro={intro} /> : null}
        {children}
      </ScrollView>
    </SafeAreaView>
  );
}

// ---- Text --------------------------------------------------------------------------------------

type LabelTone = "faint" | "signal" | "warn" | "danger" | "muted";
const labelColour = (tone: LabelTone) => (tone === "signal" ? c.primary : tone === "warn" ? c.warn : tone === "danger" ? c.danger : tone === "muted" ? c.muted : c.faint);

/** The site's `.v2-label`. */
export function Label({ children, tone = "faint", style }: { children: React.ReactNode; tone?: LabelTone; style?: StyleProp<TextStyle> }) {
  return <Text style={[labelText, { color: labelColour(tone) }, style]}>{children}</Text>;
}

/** A section title inside a card, or between cards. */
export function Heading({ children }: { children: React.ReactNode }) {
  return (
    <Text accessibilityRole="header" style={styles.heading}>
      {children}
    </Text>
  );
}

/** A labelled group of cards: a mono label with a hairline running to the edge. */
export function Section({ label, count, children }: { label: string; count?: string | number; children?: React.ReactNode }) {
  return (
    <View style={{ gap: space.md }}>
      <View style={styles.sectionRule} accessible accessibilityRole="header" accessibilityLabel={count != null ? `${label}, ${count}` : label}>
        <Label tone="muted">{label}</Label>
        <View style={styles.rule} />
        {count != null ? <Text style={[labelText, { color: c.faint }]}>{String(count)}</Text> : null}
      </View>
      {children}
    </View>
  );
}

export function Body({ children, muted, small, style, ...rest }: TextProps & { muted?: boolean; small?: boolean }) {
  const flat = StyleSheet.flatten(style) as TextStyle | undefined;
  return (
    <Text
      {...rest}
      style={[
        { color: muted ? c.muted : c.text, fontSize: small ? font.small : font.body, lineHeight: small ? 20 : 24, fontFamily: familyFor(flat?.fontWeight) },
        style,
        flat?.fontWeight ? { fontWeight: "normal" as const } : null,
      ]}
    >
      {children}
    </Text>
  );
}

// ---- Surfaces ----------------------------------------------------------------------------------

/** Hairline panel. `ticks` adds the signal corner ticks the site uses on its main panels. */
export function Card({ children, style, ticks }: { children: React.ReactNode; style?: StyleProp<ViewStyle>; ticks?: boolean }) {
  return (
    <View style={[styles.card, style]}>
      {ticks ? (
        <>
          <View pointerEvents="none" style={[styles.tick, styles.tickTL]} />
          <View pointerEvents="none" style={[styles.tick, styles.tickBR]} />
        </>
      ) : null}
      {children}
    </View>
  );
}

export function Divider() {
  return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: c.border, alignSelf: "stretch" }} />;
}

/** One figure with its label, as in the site's `Stat`. */
export function StatTile({ label, value, unit, sub, tone = "default" }: { label: string; value: string; unit?: string; sub?: string; tone?: "default" | "signal" | "warn" | "risk" }) {
  const colour = tone === "signal" ? c.primary : tone === "warn" ? c.warn : tone === "risk" ? c.danger : c.text;
  return (
    <View style={styles.stat} accessible accessibilityLabel={`${label}: ${value}${unit ? ` ${unit}` : ""}${sub ? `. ${sub}` : ""}`}>
      <Label>{label}</Label>
      <Text style={[numberText, { fontSize: font.stat, lineHeight: 36, color: colour }]} numberOfLines={1} adjustsFontSizeToFit>
        {value}
        {unit ? <Text style={{ fontSize: 13, color: c.faint }}>{` ${unit}`}</Text> : null}
      </Text>
      {sub ? <Text style={styles.statSub}>{sub}</Text> : null}
    </View>
  );
}

/** Stat tiles side by side, split by hairlines, inside one panel. */
export function StatRow({ children }: { children: React.ReactNode }) {
  const items = React.Children.toArray(children).filter(Boolean);
  return (
    <View style={styles.statRow}>
      {items.map((child, i) => (
        <View key={i} style={[styles.statCell, i > 0 && { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: c.border }]}>
          {child}
        </View>
      ))}
    </View>
  );
}

/** A small glowing dot, the site's `.v2-led`. */
export function Led({ colour = c.primary }: { colour?: string }) {
  return <View style={[styles.led, { backgroundColor: colour, shadowColor: colour }]} />;
}

/** Support against oppose as one bar, with the counts in words beside it. */
export function TallyBar({ support, oppose }: { support: number; oppose: number }) {
  const total = support + oppose;
  const share = total ? support / total : 0;
  return (
    <View style={{ gap: space.sm }} accessible accessibilityLabel={total ? `${support} support, ${oppose} oppose` : "No votes yet"}>
      <View style={styles.bar}>
        {total ? (
          <>
            <View style={{ flex: share, backgroundColor: c.primary }} />
            <View style={{ flex: 1 - share, backgroundColor: c.danger, opacity: 0.85 }} />
          </>
        ) : null}
      </View>
      <View style={styles.between}>
        <Text style={[numberText, { fontSize: 13, color: c.primary }]}>{`${support} support`}</Text>
        <Text style={[numberText, { fontSize: 13, color: total ? c.muted : c.faint }]}>{total ? `${Math.round(share * 100)}%` : "no votes yet"}</Text>
        <Text style={[numberText, { fontSize: 13, color: c.danger }]}>{`${oppose} oppose`}</Text>
      </View>
    </View>
  );
}

/** What a list shows when it has nothing in it, with one next step. */
export function Empty({ icon = "ellipse-outline", title, children, action }: { icon?: IconName; title: string; children?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <View style={styles.empty}>
      <View style={styles.emptyIcon}>
        <Ionicons name={icon} size={20} color={c.faint} />
      </View>
      <Text style={styles.emptyTitle}>{title}</Text>
      {typeof children === "string" ? <Text style={styles.emptyText}>{children}</Text> : children}
      {action}
    </View>
  );
}

// ---- Controls ----------------------------------------------------------------------------------

interface ButtonProps {
  label: string;
  onPress: () => void;
  /** Read by a screen reader instead of the label, when the label alone is not enough. */
  accessibilityLabel?: string;
  hint?: string;
  icon?: IconName;
  kind?: "primary" | "secondary" | "danger" | "ghost";
  disabled?: boolean;
  busy?: boolean;
  /** Narrow buttons sit side by side; they share the row equally. */
  flex?: boolean;
}

export function Button({ label, onPress, accessibilityLabel, hint, icon, kind = "secondary", disabled, busy, flex }: ButtonProps) {
  const off = disabled || busy;
  const bg = kind === "primary" ? c.primary : kind === "danger" ? "rgba(248,113,113,0.10)" : "transparent";
  const fg = kind === "primary" ? c.onPrimary : kind === "danger" ? c.danger : kind === "ghost" ? c.muted : c.text;
  const border = kind === "primary" ? c.primary : kind === "danger" ? "rgba(248,113,113,0.45)" : kind === "ghost" ? "transparent" : c.borderStrong;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={hint}
      accessibilityState={{ disabled: !!off, busy: !!busy }}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        flex && { flex: 1 },
        { backgroundColor: pressed && kind !== "primary" ? c.raised : bg, borderColor: border, opacity: off ? 0.4 : pressed && kind === "primary" ? 0.85 : 1 },
      ]}
    >
      {busy ? <ActivityIndicator color={fg} size="small" /> : icon ? <Ionicons name={icon} size={18} color={fg} /> : null}
      <Text style={[styles.buttonText, { color: fg, fontFamily: kind === "primary" ? family.semibold : family.medium }]}>{label}</Text>
    </Pressable>
  );
}

interface ChoiceProps<T extends string> {
  label: string;
  options: readonly { value: T; label: string; detail?: string }[];
  value: T;
  onChange: (value: T) => void;
}

/** One-of-many choice. The chosen option has a filled dot and the word "selected" for screen readers. */
export function Choice<T extends string>({ label, options, value, onChange }: ChoiceProps<T>) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.choiceWrap}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="radio"
            accessibilityLabel={o.detail ? `${o.label}, ${o.detail}` : o.label}
            accessibilityState={{ selected: on, checked: on }}
            onPress={() => onChange(o.value)}
            style={({ pressed }) => [styles.choice, { borderColor: on ? "rgba(94,234,212,0.55)" : c.border, backgroundColor: on ? c.primarySoft : pressed ? c.raised : "transparent" }]}
          >
            <View style={[styles.radio, { borderColor: on ? c.primary : c.borderStrong }]}>{on ? <View style={styles.radioDot} /> : null}</View>
            <View style={{ flexShrink: 1, gap: 2 }}>
              <Text style={{ color: c.text, fontSize: font.body, fontFamily: on ? family.semibold : family.regular }}>{o.label}</Text>
              {o.detail ? <Text style={{ color: c.muted, fontSize: font.small, lineHeight: 19, fontFamily: family.regular }}>{o.detail}</Text> : null}
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Small toggle chips in a wrapping row, for short one-of-many choices. */
export function Chips<T extends string>({ label, options, value, onChange }: ChoiceProps<T>) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.chips}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="radio"
            accessibilityLabel={o.label}
            accessibilityState={{ selected: on, checked: on }}
            onPress={() => onChange(o.value)}
            style={[styles.chip, { borderColor: on ? "rgba(94,234,212,0.55)" : c.border, backgroundColor: on ? c.primarySoft : "transparent" }]}
          >
            <Text style={{ color: on ? c.primary : c.muted, fontSize: font.small, fontFamily: on ? family.semibold : family.medium }}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Field({ label, help, ...input }: TextInputProps & { label: string; help?: string }) {
  const [focused, setFocused] = React.useState(false);
  return (
    <View style={{ gap: space.sm }}>
      <Label tone="muted">{label}</Label>
      <TextInput
        accessibilityLabel={label}
        accessibilityHint={help}
        placeholderTextColor={c.faint}
        {...input}
        onFocus={(e) => {
          setFocused(true);
          input.onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocused(false);
          input.onBlur?.(e);
        }}
        style={[styles.input, { borderColor: focused ? "rgba(94,234,212,0.55)" : c.borderStrong }, input.multiline ? { minHeight: 104, textAlignVertical: "top", paddingTop: space.md } : null]}
      />
      {help ? <Text style={styles.help}>{help}</Text> : null}
    </View>
  );
}

// ---- State -------------------------------------------------------------------------------------

export type Tone = "ok" | "warn" | "danger" | "info" | "neutral";
const TONE_ICON: Record<Tone, IconName> = { ok: "checkmark-circle", warn: "alert-circle", danger: "close-circle", info: "information-circle", neutral: "ellipse-outline" };
const toneColour = (p: Palette, tone: Tone) => (tone === "ok" ? p.ok : tone === "warn" ? p.warn : tone === "danger" ? p.danger : tone === "info" ? p.info : p.muted);

/** A state in words with a glowing dot beside it. */
export function Status({ tone, text }: { tone: Tone; text: string }) {
  const colour = toneColour(c, tone);
  return (
    <View style={[styles.status, { borderColor: colour + "55" }]} accessible accessibilityLabel={text}>
      <Led colour={colour} />
      <Text style={{ color: c.text, fontSize: 13, fontFamily: family.medium, flexShrink: 1 }}>{text}</Text>
    </View>
  );
}

/** A message box: a failure and its reason, or a plain note. Failures are announced by screen readers. */
export function Notice({ tone, title, children }: { tone: Tone; title?: string; children?: React.ReactNode }) {
  const colour = toneColour(c, tone);
  return (
    <View
      style={[styles.notice, { borderLeftColor: colour }]}
      accessible
      accessibilityRole={tone === "danger" ? "alert" : "text"}
      accessibilityLiveRegion={tone === "danger" ? "assertive" : "polite"}
    >
      <Ionicons name={TONE_ICON[tone]} size={18} color={colour} style={{ marginTop: 2 }} />
      <View style={{ flex: 1, gap: 4 }}>
        {title ? <Text style={{ color: c.text, fontSize: font.body, fontFamily: family.semibold }}>{title}</Text> : null}
        {typeof children === "string" ? <Text style={{ color: c.muted, fontSize: font.small, lineHeight: 20, fontFamily: family.regular }}>{children}</Text> : children}
      </View>
    </View>
  );
}

/** A labelled value on one line, the label in mono capitals. */
export function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.row} accessible accessibilityLabel={`${label}: ${value}`}>
      <Text style={[labelText, { flex: 1, paddingTop: 2 }]}>{label}</Text>
      <Text style={{ color: c.text, fontSize: font.small, fontFamily: family.medium, flex: 1.4, textAlign: "right", lineHeight: 20 }}>{value}</Text>
    </View>
  );
}

export function Quote({ children }: { children: string }) {
  return (
    <View style={styles.quote}>
      <Text style={{ color: c.text, fontSize: font.small, fontStyle: "italic", lineHeight: 20, fontFamily: family.regular }}>“{children}”</Text>
    </View>
  );
}

export function Loading({ label }: { label: string }) {
  return (
    <View style={styles.loading} accessible accessibilityRole="progressbar" accessibilityLabel={label}>
      <ActivityIndicator color={c.primary} size="small" />
      <Text style={{ color: c.muted, fontSize: font.small, fontFamily: family.regular, flexShrink: 1 }}>{label}</Text>
    </View>
  );
}

const hair = StyleSheet.hairlineWidth;

const styles = StyleSheet.create({
  screen: { paddingHorizontal: 20, paddingTop: space.md, gap: space.xl, paddingBottom: 56, maxWidth: 560, width: "100%", alignSelf: "center" },
  topBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: TOUCH, borderBottomWidth: hair, borderBottomColor: c.border, paddingBottom: space.sm },
  wordmark: { flexDirection: "row", alignItems: "center", gap: 10 },
  markRing: { width: 20, height: 20, borderRadius: 10, borderWidth: 1, borderColor: "rgba(94,234,212,0.6)", alignItems: "center", justifyContent: "center" },
  markDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: c.primary, shadowColor: c.primary, shadowOpacity: 0.9, shadowRadius: 6, shadowOffset: { width: 0, height: 0 } },
  markText: { fontFamily: family.monoMedium, fontSize: 14, letterSpacing: 3.2, color: c.text },
  markTag: { fontFamily: family.mono, fontSize: 9.5, letterSpacing: 1, color: c.primary, borderWidth: 1, borderColor: "rgba(45,212,191,0.4)", borderRadius: 3, paddingHorizontal: 5, paddingVertical: 1, overflow: "hidden" },
  iconButton: { width: 40, height: 40, borderRadius: radiusSmall, borderWidth: 1, borderColor: c.border, alignItems: "center", justifyContent: "center" },
  title: { color: c.text, fontSize: font.title, lineHeight: 34, fontFamily: family.semibold, letterSpacing: -0.4 },
  intro: { color: c.muted, fontSize: font.body, lineHeight: 23, fontFamily: family.regular },
  heading: { color: c.text, fontSize: font.heading, lineHeight: 24, fontFamily: family.semibold, letterSpacing: -0.2 },
  sectionRule: { flexDirection: "row", alignItems: "center", gap: space.md },
  rule: { flex: 1, height: hair, backgroundColor: c.border },
  card: { backgroundColor: c.card, borderWidth: 1, borderColor: c.border, borderRadius: radius, padding: 18, gap: space.lg },
  tick: { position: "absolute", width: 10, height: 10, borderColor: c.primary, opacity: 0.6 },
  tickTL: { top: -1, left: -1, borderTopWidth: 1, borderLeftWidth: 1, borderTopLeftRadius: radius },
  tickBR: { bottom: -1, right: -1, borderBottomWidth: 1, borderRightWidth: 1, borderBottomRightRadius: radius },
  stat: { gap: 6, minWidth: 0 },
  statSub: { color: c.faint, fontSize: 12, lineHeight: 16, fontFamily: family.regular },
  statRow: { flexDirection: "row", backgroundColor: c.card, borderWidth: 1, borderColor: c.border, borderRadius: radius },
  statCell: { flex: 1, paddingVertical: 16, paddingHorizontal: 14, minWidth: 0 },
  led: { width: 7, height: 7, borderRadius: 4, shadowOpacity: 0.9, shadowRadius: 5, shadowOffset: { width: 0, height: 0 } },
  bar: { flexDirection: "row", height: 6, borderRadius: 3, overflow: "hidden", backgroundColor: "rgba(255,255,255,0.08)" },
  between: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  empty: { alignItems: "center", gap: space.sm, paddingVertical: space.xl, paddingHorizontal: space.lg, borderWidth: 1, borderStyle: "dashed", borderColor: c.borderStrong, borderRadius: radius },
  emptyIcon: { width: 40, height: 40, borderRadius: 20, borderWidth: 1, borderColor: c.border, alignItems: "center", justifyContent: "center", marginBottom: space.xs },
  emptyTitle: { color: c.text, fontSize: font.body, fontFamily: family.semibold, textAlign: "center" },
  emptyText: { color: c.muted, fontSize: font.small, lineHeight: 20, fontFamily: family.regular, textAlign: "center", maxWidth: 300 },
  button: { minHeight: TOUCH, minWidth: TOUCH, borderRadius: radiusSmall, borderWidth: 1, paddingHorizontal: space.lg, paddingVertical: space.sm, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: space.sm },
  buttonText: { fontSize: 15, textAlign: "center", flexShrink: 1 },
  choiceWrap: { gap: space.sm },
  choice: { minHeight: 56, borderWidth: 1, borderRadius: radius, paddingHorizontal: space.md + 2, paddingVertical: space.md, flexDirection: "row", alignItems: "center", gap: space.md },
  radio: { width: 18, height: 18, borderRadius: 9, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  radioDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: c.primary },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  chip: { minHeight: 40, paddingHorizontal: 14, borderWidth: 1, borderRadius: 999, alignItems: "center", justifyContent: "center" },
  input: { minHeight: TOUCH, borderWidth: 1, borderRadius: radius, paddingHorizontal: space.md + 2, paddingVertical: space.sm, fontSize: font.body, color: c.text, backgroundColor: c.bg, fontFamily: family.regular },
  help: { color: c.faint, fontSize: 13, lineHeight: 18, fontFamily: family.regular },
  status: { flexDirection: "row", alignItems: "center", gap: space.sm, borderWidth: 1, borderRadius: 999, paddingHorizontal: space.md, paddingVertical: 6, alignSelf: "flex-start", maxWidth: "100%" },
  notice: { flexDirection: "row", gap: space.md, borderWidth: 1, borderColor: c.border, borderLeftWidth: 2, borderRadius: radius, padding: space.md + 2, backgroundColor: c.raised },
  row: { flexDirection: "row", gap: space.md, alignItems: "flex-start", paddingVertical: 2 },
  quote: { borderLeftWidth: 2, borderLeftColor: c.primary, paddingLeft: space.md, paddingVertical: space.xs },
  loading: { flexDirection: "row", alignItems: "center", gap: space.md, minHeight: TOUCH },
});
