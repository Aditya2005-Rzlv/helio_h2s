import React from "react";
import { View } from "react-native";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useFonts, Geist_400Regular, Geist_500Medium, Geist_600SemiBold, Geist_700Bold } from "@expo-google-fonts/geist";
import { GeistMono_400Regular, GeistMono_500Medium } from "@expo-google-fonts/geist-mono";
import { OutboxProvider } from "@/services/outbox";
import { SettingsProvider } from "@/services/settings";
import { useReduceMotion } from "@/ui/a11y";
import { family, usePalette } from "@/ui/theme";

export default function RootLayout() {
  const c = usePalette();
  const reduceMotion = useReduceMotion();
  const [fontsLoaded, fontError] = useFonts({ Geist_400Regular, Geist_500Medium, Geist_600SemiBold, Geist_700Bold, GeistMono_400Regular, GeistMono_500Medium });
  // A plain ink screen for the moment the fonts load, so nothing flashes in the wrong typeface.
  if (!fontsLoaded && !fontError) return <View style={{ flex: 1, backgroundColor: c.bg }} />;
  return (
    <SettingsProvider>
      <OutboxProvider>
        <StatusBar style="light" />
        <Stack
          screenOptions={{
            headerStyle: { backgroundColor: c.card },
            headerTintColor: c.text,
            headerShadowVisible: false,
            headerTitleStyle: { fontFamily: family.semibold, fontSize: 17 },
            contentStyle: { backgroundColor: c.bg },
            animation: reduceMotion ? "none" : "default",
          }}
        >
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen name="settings" options={{ title: "Settings" }} />
          <Stack.Screen name="privacy" options={{ title: "Privacy" }} />
          <Stack.Screen name="job" options={{ title: "Paid job" }} />
          <Stack.Screen name="check/[id]" options={{ headerShown: false }} />
        </Stack>
      </OutboxProvider>
    </SettingsProvider>
  );
}
