// A paid site check, from the builder's side. The planner orders the check on the HELIOS site and
// shares its /check/<id> link or code. Here the builder opens it, photographs the change with the
// in-app camera inside the site's 2-minute window, with the position read at the shutter, and
// watches the outcome: the photo checks, the planner's decision and the PayPal payment.

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Platform, RefreshControl, Text, View } from "react-native";
import { useFocusEffect, useLocalSearchParams } from "expo-router";
import { CameraView, useCameraPermissions } from "expo-camera";
import * as Haptics from "expo-haptics";
import { ApiError, errorText } from "@/lib/api";
import { clockTime } from "@/lib/format";
import { GATE_WORDS, VERDICT_WORDS, attemptOutcome, canShoot, checkIdFrom, headline, isWaiting, looksLikeEmail, payLine, usd } from "@/lib/pay";
import type { PayAttempt, PayTask } from "@/lib/schemas";
import { prepareCheckPhoto, readPosition } from "@/services/device";
import { deleteFile } from "@/services/files";
import { useSettings } from "@/services/settings";
import { loadJson, saveJson } from "@/services/storage";
import { announce } from "@/ui/a11y";
import { Body, Button, Card, Divider, Empty, Field, Label, Led, Loading, Notice, Screen, Section, StatRow, StatTile, Status, type Tone } from "@/ui/components";
import { family, labelText, space, usePalette } from "@/ui/theme";

const RECENT_KEY = "job.recent";
const POLL_MS = 5_000;

interface Recent {
  id: string;
  label: string;
  areaName: string;
  openedAt: string;
}

const daysLeft = (iso: string) => Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 86_400_000));
const STATE_WORDS: Record<PayTask["state"], string> = { unfunded: "Not funded yet", open: "Open for a photo", review: "With the planner", payout: "PayPal is paying", paid: "Paid", voided: "Closed" };
const GATE_TONE: Record<keyof typeof GATE_WORDS, Tone> = { pass: "ok", person: "warn", reject: "danger" };

function LastPhoto({ a }: { a: PayAttempt }) {
  const out = attemptOutcome(a);
  return (
    <Card>
      <Label>{`Photo ${a.n} · what the checks found`}</Label>
      {a.gates.map((g) => (
        <View key={g.id} style={{ gap: 2 }}>
          <Status tone={GATE_TONE[g.result]} text={`${GATE_WORDS[g.result]} · ${g.label}`} />
          <Body small muted>{g.detail}</Body>
        </View>
      ))}
      <Divider />
      {a.verdict ? <Body style={{ fontWeight: "600" }}>{VERDICT_WORDS[a.verdict]}</Body> : null}
      {a.verdict && a.reason ? <Body small muted>{a.reason}</Body> : a.modelNote ? <Body small muted>{a.modelNote}</Body> : null}
      {a.coverageRequest ? (
        <Notice tone="info" title="Not complete">
          {a.coverageRequest}
        </Notice>
      ) : null}
      <Status tone={out.tone} text={out.text} />
      {a.decision.recommendation === "reject"
        ? a.decision.reasons.map((r, i) => (
            <Body key={i} small muted>{`• ${r}`}</Body>
          ))
        : null}
    </Card>
  );
}

export default function JobScreen() {
  const { api, ready } = useSettings();
  const c = usePalette();
  const params = useLocalSearchParams<{ id?: string }>();
  const [permission, requestPermission] = useCameraPermissions();
  const [recent, setRecent] = useState<Recent[] | null>(null);
  const [link, setLink] = useState("");
  const [id, setId] = useState<string | null>(null);
  const [task, setTask] = useState<PayTask | null>(null);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [fetchedAt, setFetchedAt] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [scanning, setScanning] = useState(false);
  const [session, setSession] = useState<{ nonce: string; endsAt: number } | null>(null);
  const [left, setLeft] = useState(0);
  const [busy, setBusy] = useState<null | "camera" | "send">(null);
  const [stage, setStage] = useState<string | null>(null);
  const camera = useRef<CameraView>(null);
  const idRef = useRef(id);
  useEffect(() => {
    idRef.current = id;
  }, [id]);

  useEffect(() => {
    loadJson<Recent[]>(RECENT_KEY).then((r) => setRecent(Array.isArray(r) ? r : []));
  }, []);

  // heliosfield://job?id=<id> or heliosfield://check/<id> opens that check.
  useEffect(() => {
    const fromLink = typeof params.id === "string" ? checkIdFrom(params.id) : null;
    if (fromLink) setId(fromLink);
  }, [params.id]);

  const remember = useCallback((t: PayTask) => {
    setRecent((old) => {
      const next = [{ id: t.id, label: t.label, areaName: t.areaName, openedAt: new Date().toISOString() }, ...(old ?? []).filter((r) => r.id !== t.id)].slice(0, 6);
      void saveJson(RECENT_KEY, next);
      return next;
    });
  }, []);

  const load = useCallback(
    async (which: string, quiet = false) => {
      if (!quiet) setLoading(true);
      try {
        const t = await api.payTask(which);
        if (idRef.current !== which) return;
        setTask(t);
        setFetchedAt(new Date().toISOString());
        if (!quiet) {
          setProblem(null);
          remember(t);
        }
      } catch (e) {
        if (idRef.current === which && !quiet) setProblem(e instanceof ApiError && e.kind === "not_available" ? "This site check was not found on the HELIOS site. The link may be incomplete, or the check was removed." : errorText(e));
      } finally {
        if (!quiet) setLoading(false);
      }
    },
    [api, remember]
  );

  useEffect(() => {
    setTask(null);
    setSession(null);
    if (id && ready) void load(id);
  }, [id, load, ready]);

  // While the planner decides or PayPal pays, look again every few seconds.
  const waiting = task ? isWaiting(task) : false;
  useFocusEffect(
    useCallback(() => {
      if (!id || !waiting) return;
      const timer = setInterval(() => void load(id, true), POLL_MS);
      return () => clearInterval(timer);
    }, [id, waiting, load])
  );

  // Announce the moment the money moves.
  const lastState = useRef<PayTask["state"] | null>(null);
  useEffect(() => {
    if (!task) return;
    if (lastState.current && lastState.current !== task.state) {
      const h = headline(task);
      if (h) announce(`${h.title}. ${h.text}`);
      if (task.state === "paid" || task.state === "payout") Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    }
    lastState.current = task.state;
  }, [task]);

  // The site's capture window.
  useEffect(() => {
    if (!session) return;
    const tick = () => {
      const s = Math.max(0, Math.ceil((session.endsAt - Date.now()) / 1000));
      setLeft(s);
      if (s === 0) {
        setSession(null);
        setProblem("The 2-minute window ran out. Start the camera again.");
      }
    };
    tick();
    const h = setInterval(tick, 500);
    return () => clearInterval(h);
  }, [session]);

  const open = useCallback(
    (input: string) => {
      const found = checkIdFrom(input);
      if (!found) {
        setProblem("That is not a HELIOS site-check link. It looks like …/check/ followed by letters and numbers.");
        return false;
      }
      setProblem(null);
      setLink("");
      setScanning(false);
      setId(found);
      return true;
    },
    []
  );

  const startScan = useCallback(async () => {
    setProblem(null);
    const p = permission?.granted ? permission : await requestPermission();
    if (!p.granted) return setProblem("Camera permission was not given. Allow it in the phone's settings, or paste the link instead.");
    setScanning(true);
  }, [permission, requestPermission]);

  const startCamera = useCallback(async () => {
    if (!id) return;
    setProblem(null);
    setBusy("camera");
    try {
      const p = permission?.granted ? permission : await requestPermission();
      if (!p.granted) throw new Error("Camera permission was not given. Allow it in the phone's settings to photograph the site.");
      const s = await api.paySession(id);
      setSession({ nonce: s.nonce, endsAt: Date.now() + s.seconds * 1000 });
    } catch (e) {
      setSession(null);
      setProblem(errorText(e));
    } finally {
      setBusy(null);
    }
  }, [api, id, permission, requestPermission]);

  const payeeFixed = !!task?.payeeFixed;
  const shoot = useCallback(async () => {
    if (!id || !session || !camera.current) return;
    const nonce = session.nonce;
    setBusy("send");
    setProblem(null);
    let uri: string | null = null;
    try {
      setStage("Taking the photo");
      const where = readPosition().catch(() => null);
      const shot = await camera.current.takePictureAsync({ quality: 1, exif: false });
      setSession(null);
      if (!shot) throw new Error("The photo could not be taken. Start the camera again.");
      const photo = await prepareCheckPhoto(shot);
      uri = photo.uri;
      setStage("Reading your position");
      const pos = await where;
      setStage("Sending the photo and running the checks");
      const t = await api.payPhoto(id, {
        nonce,
        jpeg: photo.bytes,
        gps: pos ? { lng: pos.lng, lat: pos.lat, accuracyM: pos.accuracyM ?? 9999 } : null,
        payeeEmail: payeeFixed ? "" : email.trim(),
      });
      setTask(t);
      setFetchedAt(new Date().toISOString());
      const last = t.attempts[t.attempts.length - 1];
      if (last) announce(attemptOutcome(last).text);
    } catch (e) {
      setProblem(errorText(e));
    } finally {
      deleteFile(uri ?? undefined);
      setStage(null);
      setBusy(null);
    }
  }, [api, email, id, session, payeeFixed]);

  const h = task ? headline(task) : null;
  const last = task?.attempts[task.attempts.length - 1];
  const emailOk = !!task?.payeeFixed || looksLikeEmail(email);

  return (
    <Screen
      edges={["left", "right", "bottom"]}
      eyebrow={task ? `Paid site check · ${task.areaName}` : "Paid site check"}
      title={task ? task.label : "Paid job"}
      intro={task ? payLine(task) : "Open the site check a planner sent you, photograph the finished work on site, and get paid when the photo is accepted."}
      refreshControl={id ? <RefreshControl refreshing={loading} onRefresh={() => { if (id) void load(id); }} tintColor={c.primary} colors={[c.primary]} /> : undefined}
    >
      {id && !task && loading ? <Loading label="Opening the check on the HELIOS site" /> : null}

      {task ? (
        <>
          <StatRow>
            <StatTile label="Pay" value={task.payCents % 100 ? (task.payCents / 100).toFixed(2) : String(task.payCents / 100)} sub={task.firstHalf ? "US$ remaining" : "US$ on approval"} tone="signal" />
            <StatTile label="Attempts" value={String(task.attemptsLeft)} sub="of 3 left" tone={task.attemptsLeft ? "default" : "risk"} />
            <StatTile label="Due in" value={String(daysLeft(task.deadline))} sub="days" />
          </StatRow>

          <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm, flexWrap: "wrap" }}>
            <Led colour={task.state === "paid" ? c.ok : waiting ? c.primary : task.state === "open" ? c.primary : c.warn} />
            <Text style={[labelText, { color: c.muted }]}>{`${STATE_WORDS[task.state]} · updated ${fetchedAt ? clockTime(fetchedAt) : "now"}`}</Text>
            <Text style={labelText}>{task.mode === "sandbox" ? "· PayPal sandbox, test money" : "· simulated, no PayPal call"}</Text>
          </View>

          {h ? (
            <Notice tone={h.tone} title={h.title}>
              {h.text}
            </Notice>
          ) : null}

          <Section label="01 · What to photograph" count={task.expected.items.length}>
            <Card ticks>
              {task.kind ? <Label tone="signal">{task.kind.replace(/_/g, " ")}</Label> : null}
              {task.expected.items.map((x, i) => (
                <Body key={i}>{`• ${x}`}</Body>
              ))}
              <Divider />
              <Body small muted>{`${task.expected.photoTip} Stand within 150 m of the change.`}</Body>
            </Card>
          </Section>

          {canShoot(task) ? (
            <Section label="02 · Take the photo">
              <Card>
                {task.payeeFixed ? (
                  <Body small muted>{`Paid to the PayPal account the planner set when ordering. ${usd(task.payCents)} on acceptance.`}</Body>
                ) : (
                  <Field label="PayPal email to pay" value={email} onChangeText={setEmail} placeholder="you@example.com" keyboardType="email-address" autoCapitalize="none" autoCorrect={false} autoComplete="email" textContentType="emailAddress" />
                )}

                {session ? (
                  <View style={{ gap: space.sm }}>
                    <View style={{ borderRadius: 6, overflow: "hidden", borderWidth: 1, borderColor: c.border, aspectRatio: 3 / 4, backgroundColor: "#000" }}>
                      <CameraView ref={camera} style={{ flex: 1 }} facing="back" animateShutter />
                    </View>
                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                      <Text style={{ color: left <= 20 ? c.warn : c.text, fontFamily: family.mono, fontSize: 14 }}>{`${left} s left`}</Text>
                      <Button label="Cancel" kind="ghost" onPress={() => setSession(null)} disabled={busy === "send"} />
                    </View>
                    <Button label="Take photo and send" icon="camera" kind="primary" onPress={() => void shoot()} busy={busy === "send"} />
                  </View>
                ) : (
                  <Button
                    label={busy === "send" ? stage ?? "Sending" : "Start camera (2 minutes)"}
                    icon="camera-outline"
                    kind="primary"
                    onPress={() => void startCamera()}
                    busy={busy !== null}
                    disabled={!emailOk}
                    hint="Opens the camera and starts the site's 2-minute window for this photo"
                  />
                )}
                {busy === "send" && stage ? <Loading label={stage} /> : null}
                <Body small muted>{`${task.attemptsLeft} of 3 attempts left. Your position is read once when you take the photo.`}</Body>
                {Platform.OS === "web" ? <Body small muted>In a browser the camera needs HTTPS or localhost.</Body> : null}
              </Card>
            </Section>
          ) : null}

          {problem ? (
            <Notice tone="danger" title="Not done">
              {problem}
            </Notice>
          ) : null}

          {last ? (
            <Section label="Latest photo" count={task.attempts.length}>
              <LastPhoto a={last} />
            </Section>
          ) : null}
        </>
      ) : null}

      {id && !task && problem ? (
        <Notice tone="danger" title="The check could not be opened">
          {problem}
        </Notice>
      ) : null}

      {!task || !canShoot(task) ? (
        <Section label={task ? "Open another check" : "Open a check"}>
          <Card ticks={!task}>
            {scanning ? (
              <View style={{ gap: space.sm }}>
                <View style={{ borderRadius: 6, overflow: "hidden", borderWidth: 1, borderColor: c.border, aspectRatio: 1, backgroundColor: "#000" }}>
                  <CameraView style={{ flex: 1 }} facing="back" barcodeScannerSettings={{ barcodeTypes: ["qr"] }} onBarcodeScanned={({ data }) => { if (checkIdFrom(data)) open(data); }} />
                </View>
                <Body small muted>Point the camera at the site-check code the planner shared.</Body>
                <Button label="Stop scanning" kind="ghost" onPress={() => setScanning(false)} />
              </View>
            ) : (
              <>
                <Field label="Site-check link" value={link} onChangeText={setLink} placeholder="…/check/3f9a…" autoCapitalize="none" autoCorrect={false} help="Paste the link the planner sent, or scan its code." onSubmitEditing={() => open(link)} returnKeyType="go" />
                <View style={{ flexDirection: "row", gap: space.sm }}>
                  <Button flex label="Scan code" icon="qr-code-outline" onPress={() => void startScan()} />
                  <Button flex label="Open" icon="arrow-forward" kind="primary" onPress={() => open(link)} disabled={!link.trim()} />
                </View>
              </>
            )}
            {!id && problem ? <Notice tone="danger">{problem}</Notice> : null}
          </Card>
        </Section>
      ) : null}

      {recent && recent.filter((r) => r.id !== id).length ? (
        <Section label="Opened on this phone">
          {recent
            .filter((r) => r.id !== id)
            .map((r) => (
              <Button key={r.id} label={`${r.label} · ${r.areaName}`} icon="time-outline" onPress={() => setId(r.id)} />
            ))}
        </Section>
      ) : null}

      {!id && recent && !recent.length ? (
        <Empty icon="briefcase-outline" title="No check opened yet">
          When a planner orders a paid site check on HELIOS, they send you its link or code. Open it here to see the job and the pay.
        </Empty>
      ) : null}
    </Screen>
  );
}
