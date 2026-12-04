import React from "react";
import { type ColorValue } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { Tabs } from "expo-router/js-tabs";
import { queueCounts } from "@/lib/queue";
import { useOutbox } from "@/services/outbox";
import { useReduceMotion } from "@/ui/a11y";
import { family, usePalette } from "@/ui/theme";

type IconName = React.ComponentProps<typeof Ionicons>["name"];

const icon = (name: IconName, focusedName: IconName) =>
  function TabIcon({ color, focused }: { color: ColorValue; size: number; focused: boolean }) {
    return <Ionicons name={focused ? focusedName : name} size={21} color={typeof color === "string" ? color : undefined} />;
  };

export default function TabsLayout() {
  const c = usePalette();
  const reduceMotion = useReduceMotion();
  const { state } = useOutbox();
  const counts = queueCounts(state);
  const waiting = counts.queued + counts.sending + counts.failed;
  return (
    <Tabs
      screenOptions={{
        // Each screen draws its own HELIOS header, the same on every tab.
        headerShown: false,
        tabBarStyle: { backgroundColor: c.card, borderTopColor: c.border, borderTopWidth: 1, height: 64, paddingTop: 6, paddingBottom: 8 },
        tabBarActiveTintColor: c.primary,
        tabBarInactiveTintColor: c.faint,
        tabBarLabelStyle: { fontSize: 10, letterSpacing: 1, textTransform: "uppercase", fontFamily: family.mono },
        tabBarBadgeStyle: { backgroundColor: c.warn, color: c.onPrimary, fontSize: 11, fontFamily: family.monoMedium },
        tabBarHideOnKeyboard: true,
        animation: reduceMotion ? "none" : "shift",
        sceneStyle: { backgroundColor: c.bg },
      }}
    >
      <Tabs.Screen name="vote" options={{ title: "Vote", tabBarIcon: icon("people-outline", "people"), tabBarAccessibilityLabel: "Vote on a shared plan" }} />
      <Tabs.Screen
        name="index"
        options={{
          title: "Report",
          tabBarIcon: icon("megaphone-outline", "megaphone"),
          tabBarBadge: waiting > 0 ? waiting : undefined,
          tabBarAccessibilityLabel: waiting > 0 ? `Report, ${waiting} not sent yet` : "Report",
        }}
      />
      <Tabs.Screen name="alerts" options={{ title: "Alerts", tabBarIcon: icon("notifications-outline", "notifications"), tabBarAccessibilityLabel: "Alerts" }} />
      <Tabs.Screen name="verify" options={{ title: "Verify", tabBarIcon: icon("scan-outline", "scan"), tabBarAccessibilityLabel: "Verify a site" }} />
      <Tabs.Screen name="ask" options={{ title: "Ask", tabBarIcon: icon("mic-outline", "mic"), tabBarAccessibilityLabel: "Ask HELIOS" }} />
    </Tabs>
  );
}
