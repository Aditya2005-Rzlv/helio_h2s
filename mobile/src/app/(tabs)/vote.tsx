// A plan shared from the HELIOS site, voted on from the phone. The plan, the tallies and this
// phone's own votes all come from the site's vote route, so a vote cast here shows on the site's
// page for the same plan, and votes cast there show here on the next refresh.

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Linking, RefreshControl, Text, View } from "react-native";
import { useFocusEffect, useLocalSearchParams } from "expo-router";
import * as Haptics from "expo-haptics";
import { ApiError, consultIdFrom, errorText } from "@/lib/api";
import { clockTime } from "@/lib/format";
import type { ConsultChange, ConsultView, Stance } from "@/lib/schemas";
import { useSettings } from "@/services/settings";
import { loadJson, saveJson } from "@/services/storage";
import { announce } from "@/ui/a11y";
import { Body, Button, Card, Empty, Field, Label, Led, Loading, Notice, Screen, Section, StatRow, StatTile, TallyBar } from "@/ui/components";
import { family, labelText, space, usePalette } from "@/ui/theme";

const RECENT_KEY = "vote.recent";
const REFRESH_MS = 15_000;

interface Recent {
  id: string;
  areaName: string;
  changes: number;
  openedAt: string;
}

const daysLeft = (iso: string) => Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 86_400_000));

function ChangeCard({ change, view, busy, onVote }: { change: ConsultChange; view: ConsultView; busy: string | null; onVote: (change: ConsultChange, stance: Stance) => void }) {
  const c = usePalette();
  const t = view.tallies.changes.find((x) => x.changeId === change.id);
  const mine = view.mine[change.id]?.stance ?? null;
  const vote = (stance: Stance) => (
    <Button
      flex
      label={mine === stance ? (stance === "support" ? "You support" : "You oppose") : stance === "support" ? "Support" : "Oppose"}
      icon={stance === "support" ? (mine === stance ? "checkmark-circle" : "thumbs-up-outline") : mine === stance ? "close-circle" : "thumbs-down-outline"}
      kind={mine === stance ? (stance === "support" ? "primary" : "danger") : "secondary"}
      busy={busy === `${change.id}:${stance}`}
      disabled={view.closed || busy !== null}
      onPress={() => onVote(change, stance)}
      accessibilityLabel={`${stance === "support" ? "Support" : "Oppose"} ${change.label}${mine === stance ? ", your current vote" : ""}`}
    />
  );
  return (
    <Card>
      <View style={{ gap: 6 }}>
        <Label tone="signal">{change.kindLabel}</Label>
        <Text style={{ color: c.text, fontSize: 18, lineHeight: 24, fontFamily: family.semibold }}>{change.label}</Text>
        <Body muted small>{change.line}</Body>
      </View>
      <TallyBar support={t?.support ?? 0} oppose={t?.oppose ?? 0} />
      {t?.concerns.length ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
          {t.concerns.slice(0, 4).map((k) => (
            <View key={k.id} style={{ borderWidth: 1, borderColor: c.border, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 }}>
              <Text style={[labelText, { color: c.muted }]}>{`${k.label} · ${k.count}`}</Text>
            </View>
          ))}
        </View>
      ) : null}
      <View style={{ flexDirection: "row", gap: space.sm }}>
        {vote("support")}
        {vote("oppose")}
      </View>
    </Card>
  );
}

export default function VoteScreen() {
  const { api, ready } = useSettings();
  const c = usePalette();
  const params = useLocalSearchParams<{ id?: string }>();
  const [recent, setRecent] = useState<Recent[] | null>(null);
  const [link, setLink] = useState("");
  const [id, setId] = useState<string | null>(null);
  const [view, setView] = useState<ConsultView | null>(null);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [fetchedAt, setFetchedAt] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const idRef = useRef(id);
  idRef.current = id;

  useEffect(() => {
    loadJson<Recent[]>(RECENT_KEY).then((r) => {
      const list = Array.isArray(r) ? r : [];
      setRecent(list);
      if (!idRef.current && !params.id && list[0]) setId(list[0].id);
    });
  }, [params.id]);

  // A link such as heliosfield://vote?id=<plan id> opens that plan.
  useEffect(() => {
    const fromLink = typeof params.id === "string" ? consultIdFrom(params.id) : null;
    if (fromLink) setId(fromLink);
  }, [params.id]);

  const remember = useCallback((v: ConsultView) => {
    setRecent((old) => {
      const next = [{ id: v.id, areaName: v.areaName, changes: v.changes.length, openedAt: new Date().toISOString() }, ...(old ?? []).filter((r) => r.id !== v.id)].slice(0, 6);
      void saveJson(RECENT_KEY, next);
      return next;
    });
  }, []);

  const load = useCallback(
    async (which: string, quiet = false) => {
      if (!quiet) setLoading(true);
      try {
        const v = await api.consult(which);
        if (idRef.current !== which) return;
        setView(v);
        setProblem(null);
        setFetchedAt(new Date().toISOString());
        if (!quiet) remember(v);
      } catch (e) {
        if (idRef.current === which && !quiet) setProblem(e instanceof ApiError && e.kind === "not_available" ? "This plan was not found on the HELIOS site. The link may be incomplete, or the vote has ended." : errorText(e));
      } finally {
        if (!quiet) setLoading(false);
      }
    },
    [api, remember]
  );

  useEffect(() => {
    setView(null);
    setSaved(null);
    if (id && ready) void load(id);
  }, [id, load, ready]);

  // While this tab is open, the tallies refresh by themselves so votes cast on the site appear.
  useFocusEffect(
    useCallback(() => {
      if (!id) return;
      const timer = setInterval(() => void load(id, true), REFRESH_MS);
      return () => clearInterval(timer);
    }, [id, load])
  );

  const open = useCallback(() => {
    const found = consultIdFrom(link);
    if (!found) {
      setProblem("That is not a HELIOS plan link. It looks like …/consult/ followed by letters and numbers.");
      return;
    }
    setProblem(null);
    setLink("");
    setId(found);
  }, [link]);

  const onVote = useCallback(
    async (change: ConsultChange, stance: Stance) => {
      if (!id) return;
      setBusy(`${change.id}:${stance}`);
      setProblem(null);
      try {
        const v = await api.vote(id, change.id, stance);
        setView(v);
        setFetchedAt(new Date().toISOString());
        const msg = `Vote saved on the HELIOS site: you ${stance} ${change.label}.`;
        setSaved(msg);
        announce(msg);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      } catch (e) {
        setProblem(errorText(e));
      } finally {
        setBusy(null);
      }
    },
    [api, id]
  );

  const voted = view ? Object.keys(view.mine).length : 0;
  const siteLink = view && api.baseUrl ? `${api.baseUrl}/consult/${view.id}` : null;

  return (
    <Screen
      eyebrow="Resident vote · live"
      title={view ? view.areaName || "Shared plan" : "Your neighbourhood plan"}
      intro={view ? `Planned for ${view.year}. Vote on each change; your vote goes straight to the HELIOS site.` : "Open a plan a planner shared from HELIOS and vote on each change."}
      refreshControl={id ? <RefreshControl refreshing={loading} onRefresh={() => { if (id) void load(id); }} tintColor={c.primary} colors={[c.primary]} /> : undefined}
    >
      {id && !view && loading ? <Loading label="Opening the plan on the HELIOS site" /> : null}

      {view ? (
        <>
          <StatRow>
            <StatTile label="Changes" value={String(view.changes.length)} />
            <StatTile label="Voters" value={String(view.tallies.voters)} tone="signal" />
            <StatTile label={view.closed ? "Status" : "Days left"} value={view.closed ? "Closed" : String(daysLeft(view.expiresAt))} tone={view.closed ? "warn" : "default"} />
          </StatRow>

          <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm, flexWrap: "wrap" }}>
            <Led colour={view.closed ? c.warn : c.primary} />
            <Text style={[labelText, { color: c.muted }]}>{view.closed ? "Vote closed by the planner" : `Live · updated ${fetchedAt ? clockTime(fetchedAt) : "now"}`}</Text>
            <Text style={[labelText]}>{`· you voted on ${voted} of ${view.changes.length}`}</Text>
          </View>

          {saved ? <Notice tone="ok">{saved}</Notice> : null}
          {problem ? (
            <Notice tone="danger" title="Not done">
              {problem}
            </Notice>
          ) : null}

          <Section label="Changes in this plan" count={view.changes.length}>
            {view.changes.length ? (
              view.changes.map((ch) => <ChangeCard key={ch.id} change={ch} view={view} busy={busy} onVote={onVote} />)
            ) : (
              <Empty icon="map-outline" title="No changes in this plan">
                The planner shared this plan before drawing any changes.
              </Empty>
            )}
          </Section>

          <View style={{ gap: space.sm }}>
            {siteLink ? <Button label="Open this plan on the site" icon="open-outline" onPress={() => Linking.openURL(siteLink).catch(() => setProblem("The link could not be opened."))} /> : null}
            <Body small muted style={{ textAlign: "center" }}>
              Votes are anonymous. One vote per phone for each change; voting again replaces it.
            </Body>
          </View>
        </>
      ) : null}

      {id && !view && problem ? (
        <Notice tone="danger" title="The plan could not be opened">
          {problem}
        </Notice>
      ) : null}

      <Section label={view ? "Open another plan" : "Open a plan"}>
        <Card ticks={!view}>
          <Field label="Plan link" value={link} onChangeText={setLink} placeholder="…/consult/3f9a…" autoCapitalize="none" autoCorrect={false} help="Paste the link the planner shared from the HELIOS site." onSubmitEditing={open} returnKeyType="go" />
          <Button label="Open plan" icon="arrow-forward" kind="primary" onPress={open} disabled={!link.trim()} />
          {!view && !id && problem ? <Notice tone="danger">{problem}</Notice> : null}
        </Card>
      </Section>

      {recent && recent.filter((r) => r.id !== id).length ? (
        <Section label="Opened on this phone">
          {recent
            .filter((r) => r.id !== id)
            .map((r) => (
              <Button key={r.id} label={`${r.areaName || "Shared plan"} · ${r.changes} changes`} icon="time-outline" onPress={() => setId(r.id)} />
            ))}
        </Section>
      ) : null}

      {!id && recent && !recent.length ? (
        <Empty icon="people-outline" title="No plan opened yet">
          When a planner shares a plan from HELIOS, its link opens here. Your vote is counted on the site straight away.
        </Empty>
      ) : null}
    </Screen>
  );
}
