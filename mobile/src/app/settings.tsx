import React, { useCallback, useEffect, useState } from "react";
import { Alert, View } from "react-native";
import * as Crypto from "expo-crypto";
import { useRouter } from "expo-router";
import { createApi, errorText, normaliseBaseUrl, type FetchLike } from "@/lib/api";
import { LANGS, LANGS_NOT_ON_SERVER, type LangCode } from "@/lib/lang";
import { PLACES, isAreaCode } from "@/lib/places";
import type { AlertRole } from "@/lib/schemas";
import { fetch as expoFetch } from "expo/fetch";
import { emptyOutbox } from "@/services/files";
import { useOutbox } from "@/services/outbox";
import { configuredApiBase, useSettings } from "@/services/settings";
import { ownKeys, removeKeys } from "@/services/storage";
import { Body, Button, Card, Chips, Choice, Field, Notice, Screen, Section, type Tone } from "@/ui/components";
import * as SecureStore from "expo-secure-store";
import { space } from "@/ui/theme";

const ROLE_OPTIONS: readonly { value: AlertRole; label: string; detail: string }[] = [
  { value: "resident", label: "Resident", detail: "Alerts that were sent to residents" },
  { value: "officer", label: "Officer or field staff", detail: "Every alert for the area, with its state" },
];

export default function SettingsScreen() {
  const { settings, update, alertsKey, setAlertsKey } = useSettings();
  const outbox = useOutbox();
  const router = useRouter();

  const [address, setAddress] = useState(settings.apiBase);
  const [addressNote, setAddressNote] = useState<{ tone: Tone; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [areaCode, setAreaCode] = useState(settings.areaCode);
  const [areaNote, setAreaNote] = useState<{ tone: Tone; text: string } | null>(null);
  const [key, setKey] = useState(alertsKey);
  const [keyNote, setKeyNote] = useState<string | null>(null);

  useEffect(() => setAddress(settings.apiBase), [settings.apiBase]);
  useEffect(() => setKey(alertsKey), [alertsKey]);

  const saveAddress = useCallback(
    async (value: string) => {
      const clean = normaliseBaseUrl(value);
      if (!clean) {
        setAddressNote({ tone: "danger", text: "That is not a web address. Use something like https://example.org or http://192.168.1.20:3000." });
        return;
      }
      update({ apiBase: clean });
      setAddress(clean);
      setTesting(true);
      setAddressNote(null);
      try {
        const status = await createApi({ baseUrl: clean, fetchImpl: expoFetch as unknown as FetchLike }).ping();
        setAddressNote({ tone: "ok", text: `Saved. A server answered at ${clean} (HTTP ${status}).` });
      } catch (e) {
        setAddressNote({ tone: "warn", text: `Saved, but no server answered at ${clean}. ${errorText(e)}` });
      } finally {
        setTesting(false);
      }
    },
    [update]
  );

  const saveAreaCode = useCallback(() => {
    const code = areaCode.trim().toLowerCase();
    if (code && !isAreaCode(code)) {
      setAreaNote({ tone: "danger", text: "An area code has only lower-case letters, digits and hyphens, for example in-572." });
      return;
    }
    update({ areaCode: code });
    setAreaCode(code);
    setAreaNote({ tone: "ok", text: code ? `Saved. Alerts are asked for area ${code}.` : "Cleared. Alerts follow the place chosen above." });
  }, [areaCode, update]);

  const saveKey = useCallback(async () => {
    await setAlertsKey(key);
    setKeyNote(key.trim() ? "Saved in this phone's secure storage." : "Removed from this phone.");
  }, [key, setAlertsKey]);

  const eraseEverything = useCallback(() => {
    Alert.alert("Delete everything saved by this app?", "Unsent reports and their photos, saved alerts, saved planned changes, the plan-vote code and the access key will be removed from this phone, the server address and role go back to standard, and the random code sent with reports is replaced. Reports already sent stay with the server.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          outbox.state.items.forEach((it) => outbox.remove(it.localId));
          emptyOutbox();
          await setAlertsKey("");
          await SecureStore.deleteItemAsync("helios.field.voter").catch(() => {});
          await removeKeys((await ownKeys()).filter((k) => k !== "settings"));
          update({ apiBase: configuredApiBase(), areaCode: "", role: "resident", clientId: Crypto.randomUUID() });
          setAreaCode("");
          Alert.alert("Deleted", "Everything this app had saved on the phone was removed.");
        },
      },
    ]);
  }, [outbox, setAlertsKey, update]);

  return (
    <Screen>
      <Section label="Language">
      <Card>
        <Body small muted>Alerts and answers are shown and read aloud in this language. Menus stay in English.</Body>
        <Chips<LangCode> label="Language" options={LANGS.map((l) => ({ value: l.code, label: l.native === l.name ? l.name : `${l.native} · ${l.name}` }))} value={settings.lang} onChange={(lang) => update({ lang })} />
        <Body small muted>{`${LANGS_NOT_ON_SERVER.join(", ")} are not offered yet because the server cannot translate into them.`}</Body>
      </Card>
      </Section>

      <Section label="Place">
      <Card>
        <Chips label="Place" options={PLACES.map((p) => ({ value: p.id, label: p.name }))} value={settings.placeId} onChange={(placeId) => update({ placeId })} />
      </Card>
      </Section>

      <Section label="I am a">
      <Card>
        <Choice<AlertRole> label="Role" options={ROLE_OPTIONS} value={settings.role} onChange={(role) => update({ role })} />
      </Card>
      </Section>

      <Section label="Alert area code">
      <Card>
        <Field label="Area code (optional)" value={areaCode} onChangeText={setAreaCode} autoCapitalize="none" autoCorrect={false} help="A district alert code from your local office, such as in-572. Leave empty to follow the place chosen above." />
        <Button label="Save area code" onPress={saveAreaCode} />
        {areaNote ? <Notice tone={areaNote.tone}>{areaNote.text}</Notice> : null}
      </Card>
      </Section>

      <Section label="Server">
      <Card>
        <Field label="HELIOS site address" value={address} onChangeText={setAddress} autoCapitalize="none" autoCorrect={false} keyboardType="url" help="To use a computer on the same Wi-Fi, type its address and port, for example http://192.168.1.20:3000." />
        <View style={{ gap: space.sm }}>
          <Button label="Save and test" icon="save-outline" kind="primary" onPress={() => saveAddress(address)} busy={testing} />
          <Button kind="ghost" label="Use the standard server" onPress={() => saveAddress(configuredApiBase())} disabled={testing} />
        </View>
        {addressNote ? <Notice tone={addressNote.tone}>{addressNote.text}</Notice> : null}
        <Field label="Alerts access key (optional)" value={key} onChangeText={setKey} autoCapitalize="none" autoCorrect={false} secureTextEntry help="Only needed when the server says it needs the alerts access key." />
        <Button label="Save access key" onPress={saveKey} />
        {keyNote ? <Notice tone="ok">{keyNote}</Notice> : null}
      </Card>
      </Section>

      <Section label="Privacy">
      <Card>
        <Body small muted>No analytics. No device identifiers. Your position is read only when you send a report, check a site, or ask for alerts near you. Photos are deleted after sending.</Body>
        <Button label="Read the privacy note" icon="shield-checkmark-outline" onPress={() => router.push("/privacy")} />
        <Button label="Delete everything saved on this phone" icon="trash-outline" kind="danger" onPress={eraseEverything} />
      </Card>
      </Section>
    </Screen>
  );
}
