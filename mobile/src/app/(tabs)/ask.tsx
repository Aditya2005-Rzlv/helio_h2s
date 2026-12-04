import React, { useCallback, useEffect, useRef, useState } from "react";
import { Linking, Pressable, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { ApiError, errorText, type VoiceBody } from "@/lib/api";
import { durationText } from "@/lib/format";
import { langOf } from "@/lib/lang";
import { placeById } from "@/lib/places";
import { MAX_RECORDING_SECONDS, useVoiceRecorder } from "@/services/audio";
import { deleteFile, fileBase64 } from "@/services/files";
import { useSettings } from "@/services/settings";
import { playBase64Clip, speakText, stopSpeaking } from "@/services/speak";
import { announce, useScreenReader } from "@/ui/a11y";
import { Body, Button, Card, Field, Label, Loading, Notice, Screen, Section } from "@/ui/components";
import { TOUCH, family, font, radius, space, usePalette } from "@/ui/theme";

const MAX_QUESTION_CHARS = 400;

interface Turn {
  id: number;
  question: string;
  answer: string;
  sources: { title: string; url: string }[];
  /** The server's clip for this answer, kept in memory so it can be played again. */
  audio: { base64: string; mimeType: string | null } | null;
}

export default function AskScreen() {
  const { settings, api } = useSettings();
  const c = usePalette();
  const recorder = useVoiceRecorder();
  const screenReader = useScreenReader();
  const place = placeById(settings.placeId);
  const lang = settings.lang;

  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [speaking, setSpeaking] = useState<{ id: number; note: string | null } | null>(null);
  const holding = useRef(false);
  const finishing = useRef(false);
  const nextId = useRef(1);

  useEffect(() => () => stopSpeaking(), []);

  const speak = useCallback(
    async (turn: Turn) => {
      const end = () => setSpeaking((s) => (s?.id === turn.id ? null : s));
      setSpeaking({ id: turn.id, note: null });
      if (turn.audio && (await playBase64Clip(turn.audio.base64, turn.audio.mimeType, end))) {
        setSpeaking((s) => (s?.id === turn.id ? { id: turn.id, note: "Spoken by the server's voice." } : s));
        return;
      }
      const spoken = await speakText(api, turn.answer, lang, end);
      setSpeaking((s) => (s?.id === turn.id ? { id: turn.id, note: spoken.voice === "server" ? "Spoken by the server's voice." : `Spoken by this phone's voice. ${spoken.reason ?? ""}`.trim() } : s));
    },
    [api, lang]
  );

  const ask = useCallback(
    async (body: VoiceBody, shownQuestion: string) => {
      setBusy(true);
      setProblem(null);
      setHint(null);
      stopSpeaking();
      try {
        const reply = await api.voice({ ...body, lang, place: place.id });
        const turn: Turn = {
          id: nextId.current++,
          question: reply.transcript?.trim() || shownQuestion,
          answer: reply.answer,
          sources: (reply.sources ?? []).filter((s) => /^https?:\/\//i.test(s.url)),
          audio: reply.audioBase64 ? { base64: reply.audioBase64, mimeType: reply.audioMimeType ?? null } : null,
        };
        setTurns((t) => [turn, ...t]);
        announce("HELIOS answered.");
        void speak(turn);
      } catch (e) {
        setProblem(e instanceof ApiError && e.kind === "not_available" ? "Voice questions are not available on this server yet." : errorText(e));
      } finally {
        setBusy(false);
      }
    },
    [api, lang, place.id, speak]
  );

  const finishRecording = useCallback(async () => {
    if (finishing.current) return;
    finishing.current = true;
    try {
      const rec = await recorder.stop();
      if (!rec) {
        setHint(screenReader ? "Nothing was recorded. Tap, speak, then tap again." : "Keep the button held while you speak, then let go.");
        return;
      }
      try {
        const audioBase64 = await fileBase64(rec.uri);
        await ask({ audioBase64, audioMimeType: rec.mimeType }, "Spoken question");
      } finally {
        deleteFile(rec.uri);
      }
    } catch (e) {
      setProblem(errorText(e));
    } finally {
      finishing.current = false;
    }
  }, [ask, recorder, screenReader]);

  const beginRecording = useCallback(async () => {
    setProblem(null);
    setHint(null);
    stopSpeaking();
    setSpeaking(null);
    try {
      await recorder.start();
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
      return true;
    } catch (e) {
      setProblem(errorText(e));
      return false;
    }
  }, [recorder]);

  // Hold to talk. If the finger lifts while the microphone is still starting, the recording is ended as soon as it has started.
  const onPressIn = useCallback(async () => {
    if (screenReader || busy) return;
    holding.current = true;
    const started = await beginRecording();
    if (started && !holding.current) await finishRecording();
  }, [beginRecording, busy, finishRecording, screenReader]);

  const onPressOut = useCallback(async () => {
    if (screenReader) return;
    holding.current = false;
    if (recorder.isActive()) await finishRecording();
  }, [finishRecording, recorder, screenReader]);

  // With a screen reader, holding is not practical: one tap starts and the next tap stops.
  const onTap = useCallback(async () => {
    if (!screenReader || busy) return;
    if (recorder.isActive()) await finishRecording();
    else await beginRecording();
  }, [beginRecording, busy, finishRecording, recorder, screenReader]);

  // A question is cut off at one minute and sent as it is.
  useEffect(() => {
    if (recorder.isRecording && recorder.seconds >= MAX_RECORDING_SECONDS) {
      holding.current = false;
      void finishRecording();
    }
  }, [finishRecording, recorder.isRecording, recorder.seconds]);

  const sendText = useCallback(() => {
    const q = text.trim();
    if (q.length < 2) {
      setHint("Type a question first.");
      return;
    }
    setText("");
    void ask({ text: q }, q);
  }, [ask, text]);

  const recording = recorder.isRecording;
  const talkLabel = recording ? (screenReader ? "Stop and send the question" : "Recording. Let go to send") : screenReader ? "Start recording a question" : "Hold to talk";

  return (
    <Screen eyebrow={`Voice · ${langOf(lang).name}`} title="Ask HELIOS" intro={`Ask about heat, floods or a planned change in ${place.name}. Answers come from the HELIOS site, read aloud.`}>
      <Card ticks>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={talkLabel}
          accessibilityHint={screenReader ? "Tap once to start, tap again to stop and send" : "Press and hold while you speak, then let go to send"}
          accessibilityState={{ disabled: busy, busy }}
          disabled={busy}
          onPressIn={onPressIn}
          onPressOut={onPressOut}
          onPress={onTap}
          style={{
            minHeight: TOUCH * 3.5,
            borderRadius: radius,
            borderWidth: 1,
            borderColor: recording ? c.danger : "rgba(94,234,212,0.45)",
            backgroundColor: recording ? "rgba(248,113,113,0.10)" : c.primarySoft,
            alignItems: "center",
            justifyContent: "center",
            gap: space.sm,
            padding: space.lg,
            opacity: busy ? 0.5 : 1,
          }}
        >
          <View style={{ width: 72, height: 72, borderRadius: 36, borderWidth: 1, borderColor: recording ? c.danger : c.primary, alignItems: "center", justifyContent: "center", backgroundColor: recording ? "transparent" : c.primary }}>
            <Ionicons name={recording ? "radio-button-on" : "mic"} size={32} color={recording ? c.danger : c.onPrimary} />
          </View>
          <Text style={{ color: c.text, fontSize: 20, fontFamily: family.semibold, textAlign: "center" }}>{talkLabel}</Text>
          {recording ? <Text style={{ color: c.danger, fontSize: 15, fontFamily: family.mono }}>{durationText(recorder.seconds)}</Text> : <Label>{`Answers for ${place.name}`}</Label>}
        </Pressable>
        {busy ? <Loading label="Sending your question and waiting for the answer" /> : null}
        {hint ? <Notice tone="info">{hint}</Notice> : null}
        {problem ? (
          <Notice tone="danger" title="No answer">
            {problem}
          </Notice>
        ) : null}
      </Card>

      <Card>
        <Field label="Or type your question" value={text} onChangeText={(t) => setText(t.slice(0, MAX_QUESTION_CHARS))} maxLength={MAX_QUESTION_CHARS} multiline returnKeyType="send" />
        <Button label="Send question" icon="send" kind="primary" onPress={sendText} disabled={busy || recording} />
      </Card>

      {turns.map((turn) => {
        const on = speaking?.id === turn.id;
        return (
          <Card key={turn.id}>
            <Label>You asked</Label>
            <Body style={{ fontWeight: "600" }}>{turn.question}</Body>
            <Label tone="signal">HELIOS answered</Label>
            <Body style={{ fontSize: 17, lineHeight: 26 }}>{turn.answer}</Body>
            <Button
              label={on ? "Stop" : "Play the answer"}
              icon={on ? "stop-circle" : "volume-high"}
              onPress={() => {
                if (on) {
                  stopSpeaking();
                  setSpeaking(null);
                } else void speak(turn);
              }}
            />
            {on && speaking?.note ? <Body small muted>{speaking.note}</Body> : null}
            {turn.sources.length ? <Label>Sources</Label> : <Body small muted>The server named no sources for this answer.</Body>}
            {turn.sources.map((s, i) => (
              <Pressable
                key={i}
                accessibilityRole="link"
                accessibilityLabel={`Source: ${s.title}`}
                accessibilityHint="Opens in the browser"
                onPress={() => Linking.openURL(s.url).catch(() => setProblem("The source link could not be opened."))}
                style={{ minHeight: TOUCH, justifyContent: "center" }}
              >
                <Text style={{ color: c.primary, fontSize: font.body, textDecorationLine: "underline" }}>{s.title || s.url}</Text>
              </Pressable>
            ))}
          </Card>
        );
      })}
    </Screen>
  );
}
