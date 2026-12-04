import React, { useCallback, useEffect, useState } from "react";
import { View } from "react-native";
import * as Crypto from "expo-crypto";
import { router } from "expo-router";
import { errorText } from "@/lib/api";
import { accuracyText, clockTime, coordText } from "@/lib/format";
import type { BuiltCheck } from "@/lib/schemas";
import { CHANGE_KINDS, CHECK_RESULT_WORDS, PHOTO_PROBLEM_ADVICE, VERDICT_WORDS, kindLabel, modifierFor, parsePlannedChange, type PlannedChange, type PlannedChangeInput } from "@/lib/verify";
import { pickPhoto, preparePhoto, readPosition, type Position } from "@/services/device";
import { deleteFile } from "@/services/files";
import { useSettings } from "@/services/settings";
import { loadJson, saveJson } from "@/services/storage";
import { announce } from "@/ui/a11y";
import { Body, Button, Card, Chips, Choice, Divider, Empty, Field, Heading, Label, Loading, Notice, Row, Screen, Section, Status, type Tone } from "@/ui/components";
import { space } from "@/ui/theme";

const STORE_KEY = "plans";
const EMPTY_FORM: PlannedChangeInput = { kind: CHANGE_KINDS[0].kind, label: "", builtYear: String(new Date().getFullYear()), capexUsd: "", siteLat: "", siteLng: "" };

interface CheckRun {
  changeId: string;
  capturedAt: string;
  position: Position | null;
  positionProblem: string | null;
  result: BuiltCheck;
}

const verdictTone = (v: string): Tone => (v === "built" ? "ok" : v === "partly_built" ? "warn" : v === "not_visible" ? "danger" : "info");
const checkTone = (r: string): Tone => (r === "pass" ? "ok" : r === "flag" ? "warn" : "neutral");
const agreedWords: Record<string, { tone: Tone; text: string }> = {
  present: { tone: "ok", text: "Both readers saw it" },
  absent: { tone: "danger", text: "Both readers did not see it" },
  unclear: { tone: "info", text: "Unclear" },
  disagree: { tone: "warn", text: "The readers disagree" },
};

function Result({ run, change }: { run: CheckRun; change: PlannedChange }) {
  const r = run.result;
  return (
    <Card ticks>
      <Label tone="signal">Result</Label>
      <Heading>{change.label}</Heading>
      <Status tone={verdictTone(r.result.verdict)} text={VERDICT_WORDS[r.result.verdict] ?? r.result.verdict} />
      <Body>{r.summary}</Body>
      {r.result.reason ? <Body small muted>{r.result.reason}</Body> : null}
      {r.dual ? <Row label="Two-reader outcome" value={r.dual.outcomeWords} /> : null}
      <Row label="Why it matters" value={`${r.importance[0].toUpperCase()}${r.importance.slice(1)} importance. ${r.importanceReason}`} />
      {r.result.photoProblems.map((p) => (
        <Notice key={p} tone="warn" title="Problem with the photo">
          {PHOTO_PROBLEM_ADVICE[p] ?? p}
        </Notice>
      ))}

      <Divider />
      <Label>What was expected</Label>
      <Body small muted>{r.expected.question ? `${r.expected.kindLabel}: ${r.expected.question}` : `A finished ${r.expected.kindLabel.toLowerCase()} should show:`}</Body>
      {r.expected.items.map((item, i) => {
        const agreed = r.dual?.items[i]?.agreed;
        const mark = agreed ? agreedWords[agreed] : undefined;
        return (
          <View key={i} style={{ gap: space.xs }}>
            <Body>{`• ${item}`}</Body>
            {mark ? <Status tone={mark.tone} text={mark.text} /> : null}
          </View>
        );
      })}
      {r.coverage?.request ? <Notice tone="info" title="Another photo would help">{r.coverage.request}</Notice> : null}
      {r.result.seen.length ? <Row label="Seen in the photo" value={r.result.seen.join(", ")} /> : null}

      {r.dual ? (
        <>
          <Divider />
          <Label>The two readers</Label>
          {r.dual.readers.map((reader) => (
            <View key={reader.id} style={{ gap: space.xs }}>
              <Body style={{ fontWeight: "600" }}>{reader.label}</Body>
              <Status tone={reader.ok && reader.verdict ? verdictTone(reader.verdict) : "danger"} text={reader.ok && reader.verdict ? VERDICT_WORDS[reader.verdict] ?? reader.verdict : "Gave no usable reading"} />
              <Body small muted>{reader.reason}</Body>
            </View>
          ))}
          {r.dual.triggers.map((t, i) => (
            <Notice key={i} tone="warn" title="Needs a person to look">
              {t}
            </Notice>
          ))}
          {r.dual.independenceNote ? <Body small muted>{r.dual.independenceNote}</Body> : null}
        </>
      ) : null}

      <Divider />
      <Label>Integrity checks</Label>
      <Row label="Photo taken" value={clockTime(run.capturedAt)} />
      <Row label="Position sent" value={run.position ? `${coordText(run.position.lat, run.position.lng)}, ${accuracyText(run.position.accuracyM)}` : `None. ${run.positionProblem ?? ""}`.trim()} />
      {r.integrity?.length ? (
        r.integrity.map((ch) => (
          <View key={ch.id} style={{ gap: space.xs }}>
            <Body style={{ fontWeight: "600" }}>{ch.label}</Body>
            <Status tone={checkTone(ch.result)} text={`${CHECK_RESULT_WORDS[ch.result] ?? ch.result}${ch.heuristic ? " (rough check)" : ""}`} />
            <Body small muted>{ch.reason}</Body>
          </View>
        ))
      ) : (
        <Body small muted>The server returned no integrity checks for this photo.</Body>
      )}
      {r.recorded?.at ? <Notice tone="info">{`This reading was a recorded response from ${clockTime(r.recorded.at)}, served again by the server.`}</Notice> : null}
      <Body small muted>{r.disclaimer}</Body>
    </Card>
  );
}

export default function VerifyScreen() {
  const { api } = useSettings();
  const [plans, setPlans] = useState<PlannedChange[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState<PlannedChangeInput>(EMPTY_FORM);
  const [formErrors, setFormErrors] = useState<string[]>([]);
  const [step, setStep] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [run, setRun] = useState<CheckRun | null>(null);

  useEffect(() => {
    loadJson<PlannedChange[]>(STORE_KEY).then((saved) => {
      const list = Array.isArray(saved) ? saved : [];
      setPlans(list);
      setSelected(list[0]?.id ?? null);
      setAdding(list.length === 0);
    });
  }, []);

  const persist = useCallback((list: PlannedChange[]) => {
    setPlans(list);
    void saveJson(STORE_KEY, list);
  }, []);

  const addPlan = useCallback(() => {
    const parsed = parsePlannedChange(form);
    if (parsed.ok === false) {
      setFormErrors(parsed.errors);
      return;
    }
    const change: PlannedChange = { id: Crypto.randomUUID(), ...parsed.value };
    persist([change, ...(plans ?? [])]);
    setSelected(change.id);
    setForm(EMPTY_FORM);
    setFormErrors([]);
    setAdding(false);
    announce(`${change.label} saved and selected.`);
  }, [form, persist, plans]);

  const change = plans?.find((p) => p.id === selected) ?? null;

  const removeSelected = useCallback(() => {
    if (!plans || !change) return;
    const rest = plans.filter((p) => p.id !== change.id);
    persist(rest);
    setSelected(rest[0]?.id ?? null);
    setRun(null);
  }, [change, persist, plans]);

  const photographAndCheck = useCallback(async () => {
    if (!change) return;
    setProblem(null);
    setRun(null);
    let preparedUri: string | null = null;
    try {
      setStep("Opening the camera");
      const picked = await pickPhoto("camera");
      if (!picked) return;
      const capturedAt = picked.capturedAt ?? new Date().toISOString();
      setStep("Reading your position");
      let position: Position | null = null;
      let positionProblem: string | null = null;
      try {
        position = await readPosition();
      } catch (e) {
        positionProblem = errorText(e);
      }
      setStep("Preparing the photo");
      const prepared = await preparePhoto(picked);
      preparedUri = prepared.uri;
      setStep("Two readers are checking the photo. This can take a minute");
      const result = await api.siteCheck({
        modifier: modifierFor(change),
        year: new Date().getFullYear(),
        imageBase64: prepared.base64,
        mimeType: "image/jpeg",
        capture: { capturedAt, ...(position ? { gps: { lng: position.lng, lat: position.lat, ...(position.accuracyM != null ? { accuracyM: position.accuracyM } : {}) } } : {}) },
      });
      setRun({ changeId: change.id, capturedAt, position, positionProblem, result });
      announce(`Check finished. ${VERDICT_WORDS[result.result.verdict] ?? result.result.verdict}.`);
    } catch (e) {
      setProblem(errorText(e));
    } finally {
      // The photo is not kept after the check, whether it worked or not.
      deleteFile(preparedUri);
      setStep(null);
    }
  }, [api, change]);

  if (!plans) {
    return (
      <Screen eyebrow="Site check" title="Was it built?">
        <Loading label="Loading saved changes" />
      </Screen>
    );
  }

  return (
    <Screen eyebrow="Site check · two readers" title="Was it built?" intro="Photograph a planned change on site. Two independent readers on the HELIOS server compare the photo with what the plan promised.">
      <Card ticks>
        <Label tone="signal">Paid job</Label>
        <Body>Building for a planner? Open the site check they sent, photograph the finished work, and get paid when the photo is accepted.</Body>
        <Button label="Open a paid job" icon="briefcase-outline" kind="primary" onPress={() => router.push("/job")} />
      </Card>
      <Section label="01 · Planned change">
      <Card>
        {plans.length ? (
          <Choice
            label="Planned change"
            options={plans.map((p) => ({ value: p.id, label: p.label, detail: `${kindLabel(p.kind)}, planned for ${p.builtYear}${p.site ? "" : ", no site position"}` }))}
            value={selected ?? ""}
            onChange={(id) => {
              setSelected(id);
              setRun(null);
              setProblem(null);
            }}
          />
        ) : (
          <Empty icon="construct-outline" title="No planned change yet">
            Add the change you are here to check, copied from the plan.
          </Empty>
        )}
        <View style={{ gap: space.sm }}>
          <Button label={adding ? "Close the form" : "Add a planned change"} icon={adding ? "close" : "add"} onPress={() => setAdding((a) => !a)} />
          {change ? <Button kind="ghost" label="Delete the selected change" icon="trash-outline" onPress={removeSelected} accessibilityLabel={`Delete ${change.label} from this phone`} /> : null}
        </View>
      </Card>
      </Section>

      {adding ? (
        <Card ticks>
          <Heading>Add a planned change</Heading>
          <Body small muted>Copy these from the plan. The server decides from the kind what a photo of the finished work should show.</Body>
          <Label tone="muted">Kind of change</Label>
          <Chips label="Kind of change" options={CHANGE_KINDS.map((k) => ({ value: k.kind, label: k.label }))} value={form.kind} onChange={(kind) => setForm((f) => ({ ...f, kind }))} />
          <Field label="Name" value={form.label} onChangeText={(label) => setForm((f) => ({ ...f, label }))} maxLength={80} help="For example the street, block or shop." />
          <Field label="Year it should be built" value={form.builtYear} onChangeText={(builtYear) => setForm((f) => ({ ...f, builtYear }))} keyboardType="number-pad" maxLength={4} />
          <Field label="Planned cost in US dollars" value={form.capexUsd} onChangeText={(capexUsd) => setForm((f) => ({ ...f, capexUsd }))} keyboardType="decimal-pad" help="The server uses the cost to say how much a missing build matters." />
          <Field label="Site latitude (optional)" value={form.siteLat} onChangeText={(siteLat) => setForm((f) => ({ ...f, siteLat }))} keyboardType="numbers-and-punctuation" help="From the plan. With a site position, the server compares it with where the photo was taken." />
          <Field label="Site longitude (optional)" value={form.siteLng} onChangeText={(siteLng) => setForm((f) => ({ ...f, siteLng }))} keyboardType="numbers-and-punctuation" />
          {formErrors.length ? (
            <Notice tone="danger" title="The change was not saved">
              {formErrors.join("\n")}
            </Notice>
          ) : null}
          <Button label="Save this change" icon="save-outline" kind="primary" onPress={addPlan} />
        </Card>
      ) : null}

      {change ? (
        <Section label="02 · Photograph">
        <Card>
          <Body>Stand where the finished work is in view, in daylight. The photo, the time it was taken and your position go to the server, where two readers check it. The photo is not kept on this phone.</Body>
          {step ? <Loading label={step} /> : <Button label="Take a photo and check" icon="camera" kind="primary" onPress={photographAndCheck} accessibilityLabel={`Take a photo of ${change.label} and check it`} />}
          {problem ? (
            <Notice tone="danger" title="The check did not finish">
              {problem}
            </Notice>
          ) : null}
        </Card>
        </Section>
      ) : null}

      {run && change && run.changeId === change.id ? <Result run={run} change={change} /> : null}
    </Screen>
  );
}
