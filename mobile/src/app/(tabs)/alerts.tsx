import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshControl, View } from "react-native";
import { useRouter } from "expo-router";
import { ALERT_TEXT_NOTE, alertTextFor, alertTime, issuerLine, visibleAlerts } from "@/lib/alerts";
import { ApiError, errorText } from "@/lib/api";
import { clockTime, timeAgo } from "@/lib/format";
import { MAX_TRANSLATE_CHARS, langOf, type LangCode } from "@/lib/lang";
import { alertAreaFor, nearestPlace, placeById } from "@/lib/places";
import type { AlertView, AlertsOverview, EarthFact } from "@/lib/schemas";
import { levelWord, summariseWarning, warningLines, type WarningSummary } from "@/lib/warning";
import { readPosition } from "@/services/device";
import { useSettings } from "@/services/settings";
import { speakText, stopSpeaking } from "@/services/speak";
import { loadJson, saveJson } from "@/services/storage";
import { Body, Button, Card, Divider, Empty, Label, Loading, Notice, Row, Screen, Section, StatRow, StatTile, Status, type Tone } from "@/ui/components";
import { space, usePalette } from "@/ui/theme";

/** What was last fetched for one place, kept on the phone for reading without a connection. */
interface Bundle {
  fetchedAt: string | null;
  alerts: AlertView[] | null;
  /** The alert channel on the site and how many residents receive it. */
  channel?: { connected: boolean; bot: string | null; recipients: number | null } | null;
  outlook: WarningSummary | null;
  facts: { items: EarthFact[]; computedAt: string | null } | null;
  /** Translations from the server's translate route, by language and English text. */
  translations: Record<string, { text: string; ok: boolean }>;
}

const EMPTY: Bundle = { fetchedAt: null, alerts: null, outlook: null, facts: null, translations: {} };
type SectionErrors = { alerts?: string; outlook?: string; facts?: string };

const tKey = (lang: LangCode, text: string) => `${lang}\n${text}`;
const levelTone = (level: number): Tone => (level >= 3 ? "danger" : level >= 2 ? "warn" : level === 1 ? "info" : "ok");

/** A block of text with a Listen button. Shows which voice read it. */
function Listen({ id, text, lang, speaking, onSpeak }: { id: string; text: string; lang: LangCode; speaking: { id: string; note: string | null } | null; onSpeak: (id: string, text: string, lang: LangCode) => void }) {
  const on = speaking?.id === id;
  return (
    <View style={{ gap: space.xs }}>
      <Button label={on ? "Stop reading" : "Read aloud"} icon={on ? "stop-circle" : "volume-high"} onPress={() => onSpeak(id, text, lang)} accessibilityLabel={on ? "Stop reading aloud" : `Read this aloud in ${langOf(lang).name}`} />
      {on && speaking?.note ? <Body small muted>{speaking.note}</Body> : null}
    </View>
  );
}

export default function AlertsScreen() {
  const { settings, api, update, ready } = useSettings();
  const router = useRouter();
  const c = usePalette();
  const place = placeById(settings.placeId);
  const area = alertAreaFor(place, settings.areaCode);
  const lang = settings.lang;
  const cacheKey = `alerts.${place.id}.${settings.role}.${area ?? "none"}`;

  const [bundle, setBundle] = useState<Bundle>(EMPTY);
  const [errors, setErrors] = useState<SectionErrors>({});
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [translateError, setTranslateError] = useState<string | null>(null);
  const [nearNote, setNearNote] = useState<{ tone: Tone; text: string } | null>(null);
  const [nearBusy, setNearBusy] = useState(false);
  const [speaking, setSpeaking] = useState<{ id: string; note: string | null } | null>(null);
  /** Position from "near me". Kept in memory for this screen only; never saved or sent. */
  const position = useRef<{ lat: number; lng: number } | null>(null);
  const bundleRef = useRef(bundle);
  bundleRef.current = bundle;

  const refresh = useCallback(
    async (base: Bundle) => {
      setLoading(true);
      const next: Bundle = { ...base };
      const errs: SectionErrors = {};
      let anyFresh = false;
      await Promise.all([
        area
          ? api
              .alertsOverview(area, settings.role)
              .then((o: AlertsOverview) => {
                next.alerts = o.alerts;
                next.channel = o.connection ? { connected: o.connection.connected, bot: o.connection.botUsername ?? null, recipients: o.audience?.recipients ?? null } : null;
                anyFresh = true;
              })
              .catch((e) => {
                errs.alerts = errorText(e);
              })
          : Promise.resolve(),
        place.warningCity
          ? api
              .indiaWarning(place.warningCity)
              .then((w) => {
                next.outlook = summariseWarning(w, position.current);
                anyFresh = true;
              })
              .catch((e) => {
                errs.outlook = errorText(e);
              })
          : Promise.resolve(),
        place.earthPlace
          ? api
              .earth(place.earthPlace)
              .then((f) => {
                next.facts = { items: f.facts, computedAt: f.computedAt ?? null };
                anyFresh = true;
              })
              .catch((e) => {
                errs.facts = e instanceof ApiError && e.kind === "not_available" ? "Facts for this place are not available on this server yet." : errorText(e);
              })
          : Promise.resolve(),
      ]);
      if (anyFresh) next.fetchedAt = new Date().toISOString();
      setBundle(next);
      setErrors(errs);
      setLoading(false);
      if (anyFresh) await saveJson(cacheKey, next);
    },
    [api, area, cacheKey, place.earthPlace, place.warningCity, settings.role]
  );

  // Show what is saved for this place straight away, then ask the server.
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    setLoaded(false);
    setErrors({});
    loadJson<Bundle>(cacheKey).then((saved) => {
      if (!alive) return;
      const base = saved && typeof saved === "object" ? { ...EMPTY, ...saved, translations: saved.translations ?? {} } : EMPTY;
      setBundle(base);
      setLoaded(true);
      void refresh(base);
    });
    return () => {
      alive = false;
      stopSpeaking();
    };
  }, [cacheKey, ready, refresh]);

  const shown = useMemo(() => (bundle.alerts ? visibleAlerts(bundle.alerts, settings.role) : []), [bundle.alerts, settings.role]);
  const outlookEnglish = useMemo(() => (bundle.outlook ? warningLines(bundle.outlook).join(" ") : null), [bundle.outlook]);

  // Ask the translate route for any text that has no version in the chosen language yet.
  useEffect(() => {
    if (lang === "en" || loading || !loaded) return;
    const wanted = new Set<string>();
    for (const a of shown) if (alertTextFor(a, lang).source === "needs_translation") wanted.add(a.english);
    if (outlookEnglish) wanted.add(outlookEnglish);
    const missing = [...wanted].filter((t) => t.length <= MAX_TRANSLATE_CHARS && !bundleRef.current.translations[tKey(lang, t)]);
    if (!missing.length) return;
    let alive = true;
    (async () => {
      const got: Bundle["translations"] = {};
      let failure: string | null = null;
      for (const text of missing) {
        try {
          const t = await api.translate(text, lang);
          got[tKey(lang, text)] = { text: t.translation, ok: t.check.ok };
        } catch (e) {
          failure = errorText(e);
          break;
        }
      }
      if (!alive) return;
      setTranslateError(failure);
      if (Object.keys(got).length) {
        const next = { ...bundleRef.current, translations: { ...bundleRef.current.translations, ...got } };
        setBundle(next);
        await saveJson(cacheKey, next);
      }
    })();
    return () => {
      alive = false;
    };
  }, [api, cacheKey, lang, loaded, loading, outlookEnglish, shown]);

  /** The text to show for an English original: a checked translation when there is one, else the English. */
  const inLang = useCallback(
    (english: string): { text: string; lang: LangCode; note: string | null } => {
      if (lang === "en") return { text: english, lang: "en", note: null };
      const t = bundle.translations[tKey(lang, english)];
      if (t?.ok) return { text: t.text, lang, note: null };
      if (t) return { text: english, lang: "en", note: "The translation's numbers did not match the English, so the English text is shown." };
      return { text: english, lang: "en", note: `Not yet available in ${langOf(lang).name}. English is shown.` };
    },
    [bundle.translations, lang]
  );

  const onSpeak = useCallback(
    async (id: string, text: string, textLang: LangCode) => {
      if (speaking?.id === id) {
        stopSpeaking();
        setSpeaking(null);
        return;
      }
      setSpeaking({ id, note: "Getting the voice…" });
      const end = () => setSpeaking((s) => (s?.id === id ? null : s));
      const spoken = await speakText(api, text, textLang, end);
      setSpeaking((s) => (s?.id === id ? { id, note: spoken.voice === "server" ? "Read by the server's voice." : `Read by this phone's voice. ${spoken.reason ?? ""}`.trim() } : s));
    },
    [api, speaking]
  );

  const nearMe = useCallback(async () => {
    setNearBusy(true);
    setNearNote(null);
    try {
      const p = await readPosition();
      const near = nearestPlace(p.lat, p.lng);
      if (!near) {
        position.current = null;
        setNearNote({ tone: "warn", text: "None of the places HELIOS covers is within 150 km of you. The place chosen in Settings is still shown." });
        return;
      }
      position.current = near.inside ? { lat: p.lat, lng: p.lng } : null;
      setNearNote({ tone: "ok", text: near.inside ? `You are in ${near.place.name}. Your position stayed on this phone.` : `${near.place.name} is the nearest place, about ${Math.round(near.km)} km away. Your position stayed on this phone.` });
      if (near.place.id !== settings.placeId) update({ placeId: near.place.id });
      else void refresh(bundleRef.current);
    } catch (e) {
      setNearNote({ tone: "danger", text: errorText(e) });
    } finally {
      setNearBusy(false);
    }
  }, [refresh, settings.placeId, update]);

  const failed = Object.values(errors).filter(Boolean).length;
  const nothingToAsk = !area && !place.warningCity && !place.earthPlace;

  return (
    <Screen
      eyebrow={`Alerts · ${place.country}`}
      title={place.name}
      intro="Official alerts from the HELIOS site, the heat and rain outlook, and satellite facts for this place."
      refreshControl={<RefreshControl refreshing={loading} onRefresh={() => refresh(bundleRef.current)} tintColor={c.primary} colors={[c.primary]} accessibilityLabel="Pull to refresh alerts" />}
    >
      <Card ticks>
        <Row label="Language" value={`${langOf(lang).native} (${langOf(lang).name})`} />
        <Row label="Shown for" value={settings.role === "officer" ? "Officers and field staff" : "Residents"} />
        <Row label="Last fetched" value={bundle.fetchedAt ? `${clockTime(bundle.fetchedAt)} (${timeAgo(bundle.fetchedAt)})` : "Never on this phone"} />
        <View style={{ flexDirection: "row", gap: space.sm }}>
          <Button flex label="Refresh" icon="refresh" onPress={() => refresh(bundleRef.current)} busy={loading} />
          <Button flex label="Near me" icon="locate" onPress={nearMe} busy={nearBusy} accessibilityLabel="Use the place nearest to me" hint="Reads your position once and keeps it on this phone" />
        </View>
        <Button kind="ghost" label="Change place or language" icon="options-outline" onPress={() => router.push("/settings")} />
        {nearNote ? <Notice tone={nearNote.tone}>{nearNote.text}</Notice> : null}
      </Card>

      {!loaded ? <Loading label="Loading saved alerts" /> : null}
      {failed > 0 && bundle.fetchedAt ? (
        <Notice tone="warn" title="Showing saved information">
          {`Some of this could not be refreshed, so what was saved at ${clockTime(bundle.fetchedAt)} is shown. The reason is given in each section.`}
        </Notice>
      ) : null}
      {translateError ? (
        <Notice tone="warn" title={`Translation into ${langOf(lang).name} did not work`}>
          {`${translateError} English is shown where there is no translation.`}
        </Notice>
      ) : null}

      <Section label="Official alerts" count={bundle.alerts ? shown.length : undefined}>
      {!area ? (
        <Empty icon="notifications-off-outline" title="No alert area here yet">
          An officer can give you an area code to type in Settings.
        </Empty>
      ) : (
        <>
          {bundle.channel ? (
            <StatRow>
              <StatTile label="Channel" value={bundle.channel.connected ? "Live" : "Off"} tone={bundle.channel.connected ? "signal" : "warn"} sub={bundle.channel.bot ? `@${bundle.channel.bot}` : undefined} />
              <StatTile label="Subscribers" value={bundle.channel.recipients != null ? String(bundle.channel.recipients) : "–"} sub={`area “${area}”`} />
            </StatRow>
          ) : null}
          {errors.alerts ? (
            <Notice tone="danger" title="Alerts could not be loaded">
              {errors.alerts}
            </Notice>
          ) : null}
          {bundle.alerts && !shown.length ? (
            <Empty icon="checkmark-done-outline" title="All quiet">
              {settings.role === "resident" ? "No alert has been sent for this area. New alerts from the site show here." : "No alert has been drafted for this area."}
            </Empty>
          ) : null}
          {!bundle.alerts && !errors.alerts && loading ? <Loading label="Asking the server for alerts" /> : null}
          {shown.map((a) => {
            const own = alertTextFor(a, lang);
            const t = own.source === "needs_translation" ? inLang(a.english) : { text: own.text, lang: own.lang, note: ALERT_TEXT_NOTE[own.source] };
            return (
              <Card key={a.id}>
                <Status tone={a.state === "sent" ? "ok" : a.state === "cancelled" ? "danger" : "info"} text={a.state === "sent" ? `Sent ${clockTime(alertTime(a))}` : a.stateWords} />
                <Body style={{ fontSize: 19, lineHeight: 28 }}>{t.text}</Body>
                {t.note ? <Body small muted>{t.note}</Body> : null}
                <Label>{`${a.areaName} · ${issuerLine(a.issuer) || "No issuer named"}`}</Label>
                <Listen id={a.id} text={t.text} lang={t.lang} speaking={speaking} onSpeak={onSpeak} />
              </Card>
            );
          })}
        </>
      )}
      </Section>

      {place.warningCity ? (
        <Section label="Heat and rain outlook">
          {errors.outlook ? (
            <Notice tone="danger" title="The outlook could not be loaded">
              {errors.outlook}
            </Notice>
          ) : null}
          {!bundle.outlook && !errors.outlook && loading ? <Loading label="Asking the server for the outlook" /> : null}
          {bundle.outlook && outlookEnglish
            ? (() => {
                const o = bundle.outlook;
                const t = inLang(outlookEnglish);
                return (
                  <Card>
                    <View style={{ gap: space.sm }}>
                      <Status tone={levelTone(o.heat.level)} text={`Heat: ${o.heat.band}. ${levelWord(o.heat.level)}`} />
                      <Status tone={levelTone(o.rain.level)} text={`Rain: ${o.rain.band}. ${levelWord(o.rain.level)}`} />
                    </View>
                    <Body style={{ fontSize: 19, lineHeight: 28 }}>{t.text}</Body>
                    {t.note ? <Body small muted>{t.note}</Body> : null}
                    <Row label="Forecast fetched by the server" value={clockTime(o.generatedAt)} />
                    {o.stale ? <Notice tone="warn" title="The server served an older forecast">{o.staleReason ?? "The forecast source did not answer."}</Notice> : null}
                    <Listen id="outlook" text={t.text} lang={t.lang} speaking={speaking} onSpeak={onSpeak} />
                    <Body small muted>{o.sourceNote}</Body>
                    {o.caveats.map((cv, i) => (
                      <Body key={i} small muted>{`• ${cv}`}</Body>
                    ))}
                  </Card>
                );
              })()
            : null}
        </Section>
      ) : null}

      {place.earthPlace ? (
        <Section label="From satellites">
          {errors.facts ? (
            <Notice tone="danger" title="The facts could not be loaded">
              {errors.facts}
            </Notice>
          ) : null}
          {bundle.facts ? (
            <Card>
              {bundle.facts.items.map((f, i) => (
                <View key={i} style={{ gap: 6 }}>
                  {i > 0 ? <Divider /> : null}
                  <Label>{f.label}</Label>
                  <Body style={{ fontWeight: "600" }}>{f.value}</Body>
                  <Body small muted>{f.source}</Body>
                </View>
              ))}
              {bundle.facts.computedAt ? <Body small muted>{`Computed ${bundle.facts.computedAt}. Shown in English as the server wrote it.`}</Body> : null}
            </Card>
          ) : null}
          {!bundle.facts && !errors.facts && loading ? <Loading label="Asking the server for satellite facts" /> : null}
        </Section>
      ) : null}

      {nothingToAsk ? <Body muted>The server holds nothing for this place yet.</Body> : null}
    </Screen>
  );
}
