import React, { useCallback, useEffect, useState } from "react";
import { Image, View } from "react-native";
import * as Crypto from "expo-crypto";
import * as Haptics from "expo-haptics";
import { errorText } from "@/lib/api";
import { accuracyText, clockTime, coordText, durationText, timeAgo, yesNo } from "@/lib/format";
import { placeById } from "@/lib/places";
import { QUEUE_STATUS_WORDS, type QueueItem, type ReportDraft } from "@/lib/queue";
import type { NearbyReport, ReportKind, ReportStatus } from "@/lib/schemas";
import { MAX_RECORDING_SECONDS, useVoiceRecorder, type Recording } from "@/services/audio";
import { pickPhoto, preparePhoto, readPosition, type Position, type PreparedPhoto } from "@/services/device";
import { deleteFile, keepInOutbox } from "@/services/files";
import { useOutbox } from "@/services/outbox";
import { useSettings } from "@/services/settings";
import { announce } from "@/ui/a11y";
import { Body, Button, Card, Choice, Divider, Empty, Field, Heading, Label, Loading, Notice, Quote, Row, Screen, Section, StatRow, StatTile, Status, type Tone } from "@/ui/components";
import { radius, space } from "@/ui/theme";

const MAX_NOTE_CHARS = 600;

const KIND_OPTIONS: readonly { value: ReportKind; label: string; detail: string }[] = [
  { value: "flood", label: "Flood", detail: "Water on a road, in homes or rising" },
  { value: "heat", label: "Heat", detail: "Dangerous heat, people affected, no shade or water" },
];

const SERVER_STATUS: Record<ReportStatus, { tone: Tone; text: string }> = {
  accepted: { tone: "ok", text: "Accepted by the server" },
  needs_review: { tone: "warn", text: "Waiting for a person to review" },
  rejected: { tone: "danger", text: "Not accepted by the server" },
};

function queueStatus(item: QueueItem, online: boolean): { tone: Tone; text: string } {
  if (item.status === "sent") return { tone: "ok", text: QUEUE_STATUS_WORDS.sent };
  if (item.status === "sending") return { tone: "info", text: QUEUE_STATUS_WORDS.sending };
  if (item.status === "failed") return { tone: "danger", text: QUEUE_STATUS_WORDS.failed };
  if (!online) return { tone: "info", text: "Queued: will send when the connection returns" };
  return { tone: "info", text: item.attempts > 0 ? `Queued: next try ${clockTime(item.nextAttemptAt)}` : QUEUE_STATUS_WORDS.queued };
}

function ReportCard({ item, online, onRetry, onRemove }: { item: QueueItem; online: boolean; onRetry: () => void; onRemove: () => void }) {
  const status = queueStatus(item, online);
  const r = item.result;
  const title = `${item.kind === "flood" ? "Flood" : "Heat"} report, ${clockTime(item.createdAt)}`;
  return (
    <Card>
      <Heading>{title}</Heading>
      <Status tone={status.tone} text={status.text} />
      <Body small muted>
        {[item.hadPhoto ? "Photo" : null, item.hadAudio ? "Voice note" : null, item.draft?.text ? "Typed note" : null].filter(Boolean).join(", ") || "No attachments"}
        {item.status === "sent" ? " (deleted from the phone after sending)" : ""}
      </Body>
      {item.lastError && item.status !== "sent" ? (
        <Notice tone={item.status === "failed" ? "danger" : "warn"} title={item.status === "failed" ? "Not sent" : `Try ${item.attempts} did not go through`}>
          {item.lastError}
        </Notice>
      ) : null}
      {r ? (
        <View style={{ gap: space.sm }}>
          <Status tone={SERVER_STATUS[r.status].tone} text={SERVER_STATUS[r.status].text} />
          <Label>What the server understood</Label>
          <Body>{r.reading.summary}</Body>
          {r.kind === "flood" ? <Row label="Water depth" value={r.reading.waterDepthCm != null ? `${r.reading.waterDepthCm} cm` : "Not stated"} /> : null}
          {r.kind === "flood" ? <Row label="Road blocked" value={yesNo(r.reading.roadBlocked)} /> : null}
          <Row label="People need help" value={yesNo(r.reading.peopleNeedHelp)} />
          {r.reading.quotes.length ? <Label>The words it relied on</Label> : <Body small muted>The server quoted no words from this report.</Body>}
          {r.reading.quotes.map((q, i) => (
            <Quote key={i}>{q}</Quote>
          ))}
          {r.reading.dropped.length ? (
            <Notice tone="warn" title="Left out by the server">
              {r.reading.dropped.join("\n")}
            </Notice>
          ) : null}
          {r.transcript ? <Row label="Your voice note, as heard" value={r.transcript} /> : null}
          {r.screen?.state ? <Row label="Safety screen" value={r.screen.state} /> : null}
          <Row label="Server reference" value={r.id} />
        </View>
      ) : null}
      <View style={{ gap: space.sm }}>
        {item.status === "failed" || (item.status === "queued" && item.attempts > 0) ? (
          <Button label="Try again now" icon="refresh" onPress={onRetry} accessibilityLabel={`Try sending the ${title} again now`} disabled={item.canRetry === false} />
        ) : null}
        {item.canRetry === false ? <Body small muted>The server refused this report itself, so sending it again will not help.</Body> : null}
        {item.status !== "sending" ? <Button kind="ghost" label={item.status === "sent" ? "Remove from this list" : "Delete report"} icon="trash-outline" onPress={onRemove} accessibilityLabel={`Delete the ${title} from this phone`} /> : null}
      </View>
    </Card>
  );
}

export default function ReportScreen() {
  const { settings, api } = useSettings();
  const outbox = useOutbox();
  const recorder = useVoiceRecorder();
  const place = placeById(settings.placeId);

  const [kind, setKind] = useState<ReportKind>("flood");
  const [photo, setPhoto] = useState<PreparedPhoto | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [text, setText] = useState("");
  const [voice, setVoice] = useState<Recording | null>(null);
  const [position, setPosition] = useState<Position | null>(null);
  const [positionBusy, setPositionBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [nearby, setNearby] = useState<{ loading: boolean; error?: string; reports?: NearbyReport[] }>({ loading: false });

  const addPhoto = useCallback(async (source: "camera" | "library") => {
    setProblem(null);
    setPhotoBusy(true);
    try {
      const picked = await pickPhoto(source);
      if (!picked) return;
      const prepared = await preparePhoto(picked);
      setPhoto((old) => {
        deleteFile(old?.uri);
        return prepared;
      });
    } catch (e) {
      setProblem(errorText(e));
    } finally {
      setPhotoBusy(false);
    }
  }, []);

  const removePhoto = useCallback(() => {
    setPhoto((old) => {
      deleteFile(old?.uri);
      return null;
    });
  }, []);

  const toggleRecording = useCallback(async () => {
    setProblem(null);
    try {
      if (recorder.isActive()) {
        const rec = await recorder.stop();
        if (rec) setVoice(rec);
        else setProblem("Nothing was recorded. Try again and speak for a second or more.");
      } else {
        setVoice((old) => {
          deleteFile(old?.uri);
          return null;
        });
        await recorder.start();
      }
    } catch (e) {
      setProblem(errorText(e));
    }
  }, [recorder]);

  // A voice note is stopped at one minute and kept.
  useEffect(() => {
    if (recorder.isRecording && recorder.seconds >= MAX_RECORDING_SECONDS) void toggleRecording();
  }, [recorder.isRecording, recorder.seconds, toggleRecording]);

  const attachPosition = useCallback(async (): Promise<Position | null> => {
    setPositionBusy(true);
    try {
      const p = await readPosition();
      setPosition(p);
      return p;
    } catch (e) {
      setProblem(errorText(e));
      return null;
    } finally {
      setPositionBusy(false);
    }
  }, []);

  const send = useCallback(async () => {
    setProblem(null);
    setDone(null);
    const note = text.trim();
    if (!note && !voice && !photo) {
      setProblem("Add a photo, a typed note or a voice note before sending.");
      return;
    }
    setSending(true);
    try {
      const where = position ?? (await attachPosition());
      if (!where) return;
      const name = Crypto.randomUUID();
      const draft: ReportDraft = { kind, lang: settings.lang, lat: where.lat, lng: where.lng, capturedAt: new Date().toISOString() };
      if (where.accuracyM != null) draft.accuracyM = where.accuracyM;
      if (note) draft.text = note.slice(0, MAX_NOTE_CHARS);
      if (photo) {
        draft.photoUri = keepInOutbox(photo.uri, `${name}.jpg`);
        deleteFile(photo.uri);
      }
      if (voice) {
        draft.audioUri = keepInOutbox(voice.uri, `${name}.m4a`);
        draft.audioMimeType = voice.mimeType;
        deleteFile(voice.uri);
      }
      outbox.enqueue(draft);
      setPhoto(null);
      setVoice(null);
      setText("");
      setPosition(null);
      const message = outbox.online ? "Report added. Sending now." : "Report queued. It will send when the connection returns.";
      setDone(message);
      announce(message);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    } catch (e) {
      setProblem(errorText(e));
    } finally {
      setSending(false);
    }
  }, [attachPosition, kind, outbox, photo, position, settings.lang, text, voice]);

  const loadNearby = useCallback(async () => {
    setNearby({ loading: true });
    try {
      setNearby({ loading: false, reports: await api.reportsIn(place.bbox) });
    } catch (e) {
      setNearby({ loading: false, error: errorText(e) });
    }
  }, [api, place]);

  return (
    <Screen eyebrow={`Field report · ${place.name}`} title="Report what you see" intro="A flood or a heat problem, with a photo, a note or your voice. It reaches the HELIOS map with your position.">
      {!outbox.online ? (
        <Notice tone="warn" title="No connection">
          You can still make a report. It waits on this phone and sends by itself when the connection returns.
        </Notice>
      ) : null}

      <Card ticks>
        <Label>01 · Kind</Label>
        <Choice label="Kind of report" options={KIND_OPTIONS} value={kind} onChange={setKind} />
      </Card>

      <Card>
        <Label>02 · Photo</Label>
        {photo ? (
          <View style={{ gap: space.sm }}>
            <Image source={{ uri: photo.uri }} accessibilityLabel="The photo you added" style={{ width: "100%", aspectRatio: photo.width / photo.height, maxHeight: 280, borderRadius: radius }} resizeMode="contain" />
            <Body small muted>{`${photo.width} × ${photo.height} px, ${Math.round(photo.bytes / 1024)} kB after resizing`}</Body>
            <Button label="Remove photo" icon="close" onPress={removePhoto} />
          </View>
        ) : photoBusy ? (
          <Loading label="Preparing the photo" />
        ) : (
          <View style={{ gap: space.sm }}>
            <View style={{ flexDirection: "row", gap: space.sm }}>
              <Button flex label="Camera" icon="camera-outline" onPress={() => addPhoto("camera")} accessibilityLabel="Take a photo" />
              <Button flex label="Library" icon="images-outline" onPress={() => addPhoto("library")} accessibilityLabel="Choose a photo" />
            </View>
          </View>
        )}
      </Card>

      <Card>
        <Label>03 · Note</Label>
        <Field
          label="Type what you see"
          value={text}
          onChangeText={(t) => setText(t.slice(0, MAX_NOTE_CHARS))}
          multiline
          maxLength={MAX_NOTE_CHARS}
          help={`${text.length} of ${MAX_NOTE_CHARS} characters. For example: how deep the water is, whether the road is blocked, whether anyone needs help.`}
        />
        <Body muted small>Or say it. The server writes down what you said and shows it back to you.</Body>
        <Button
          label={recorder.isRecording ? `Stop recording (${durationText(recorder.seconds)})` : voice ? "Record again" : "Record a voice note"}
          icon={recorder.isRecording ? "stop-circle" : "mic"}
          kind={recorder.isRecording ? "danger" : "secondary"}
          onPress={toggleRecording}
          hint="Recordings stop by themselves after one minute"
        />
        {voice && !recorder.isRecording ? <Status tone="ok" text={`Voice note attached, ${durationText(voice.seconds)}`} /> : null}
      </Card>

      <Card>
        <Label>04 · Position</Label>
        {position ? (
          <View style={{ gap: space.xs }}>
            <Status tone="ok" text="Position attached" />
            <Row label="Where" value={coordText(position.lat, position.lng)} />
            <Row label="Accuracy" value={accuracyText(position.accuracyM)} />
          </View>
        ) : (
          <Body muted small>Your position is read once and sent with the report, with how accurate the phone says it is. If you skip this step it is read when you press Send.</Body>
        )}
        <Button label={position ? "Read my position again" : "Attach my position"} icon="locate" onPress={attachPosition} busy={positionBusy} />
      </Card>

      {problem ? (
        <Notice tone="danger" title="Not done">
          {problem}
        </Notice>
      ) : null}
      {done ? <Notice tone="ok">{done}</Notice> : null}
      <Button label="Send report" icon="send" kind="primary" onPress={send} busy={sending} disabled={recorder.isRecording || photoBusy} />

      <Section label="Your reports" count={outbox.ready ? outbox.state.items.length : undefined}>
        {!outbox.ready ? <Loading label="Loading your reports" /> : null}
        {outbox.ready && !outbox.state.items.length ? (
          <Empty icon="document-text-outline" title="No reports yet">
            Reports you send appear here with what the server understood from them.
          </Empty>
        ) : null}
        {outbox.state.items.map((item) => (
          <ReportCard key={item.localId} item={item} online={outbox.online} onRetry={() => outbox.retry(item.localId)} onRemove={() => outbox.remove(item.localId)} />
        ))}
      </Section>

      <Section label={`Nearby · ${place.name}`}>
      <Card>
        <Body muted small>Reports from others in the last 48 hours, with positions rounded by the server. No names or photos.</Body>
        <Button label={nearby.reports ? "Refresh reports" : "Load recent reports"} icon="refresh" onPress={loadNearby} busy={nearby.loading} />
        {nearby.error ? (
          <Notice tone="danger" title="Could not load reports">
            {nearby.error}
          </Notice>
        ) : null}
        {nearby.reports && !nearby.reports.length ? <Body muted>The server has no reports for this place in the last 48 hours.</Body> : null}
        {nearby.reports?.length ? (
          <StatRow>
            <StatTile label="Reports" value={String(nearby.reports.length)} />
            <StatTile label="Flood" value={String(nearby.reports.filter((r) => r.kind === "flood").length)} tone="signal" />
            <StatTile label="Heat" value={String(nearby.reports.filter((r) => r.kind === "heat").length)} tone="warn" />
          </StatRow>
        ) : null}
        {nearby.reports?.map((r) => (
          <View key={r.id} style={{ gap: space.xs }}>
            <Divider />
            <Label tone={r.kind === "flood" ? "signal" : "warn"}>{`${r.kind} · ${timeAgo(r.at)}`}</Label>
            <Body small>{r.summary}</Body>
            <Body small muted>{`${coordText(r.lat, r.lng)} · ${SERVER_STATUS[r.status].text}`}</Body>
          </View>
        ))}
      </Card>
      </Section>
    </Screen>
  );
}
