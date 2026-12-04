import React, { useEffect } from "react"
import { useColorScheme } from "react-native"
import { Tabs, Redirect } from "expo-router"
import { Ionicons } from "@expo/vector-icons"
import { useAuth } from "../../lib/auth"
import { syncPushRegistration } from "../../lib/notifications"
import { COLORS, SANS_600 } from "../../lib/theme"

// The tab bar types its tint as ColorValue, which admits numbers and null, but
// it only ever passes back the theme strings set in screenOptions below.
function tabIcon(name: React.ComponentProps<typeof Ionicons>["name"]) {
  return function TabIcon({ color, size }: { color: unknown; size: number }) {
    return <Ionicons name={name} size={size} color={color as string} />
  }
}

export default function TabLayout() {
  const { user } = useAuth()
  const scheme = useColorScheme()
  const t = scheme === "dark" ? COLORS.dark : COLORS.light

  // Refresh the device token for someone who already granted permission. The
  // prompt itself lives on Profile, behind a control the user pressed — asking
  // cold on first open spends the one prompt iOS allows on no context at all.
  useEffect(() => {
    if (user) {
      syncPushRegistration()
    }
  }, [user])

  if (!user) return <Redirect href="/(auth)/login" />

  return (
    <Tabs
      screenOptions={{
        tabBarActiveTintColor: t.accent,
        tabBarInactiveTintColor: t.fgMuted,
        tabBarStyle: {
          backgroundColor: t.surface,
          borderTopColor: t.border,
          borderTopWidth: 1,
          elevation: 0,
          shadowOpacity: 0,
        },
        tabBarLabelStyle: {
          fontFamily: SANS_600,
          fontSize: 10.5,
          letterSpacing: 0.1,
        },
        headerShown: false,
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          tabBarLabel: "Home",
          tabBarIcon: tabIcon("home-outline"),
        }}
      />
      <Tabs.Screen
        name="search"
        options={{
          tabBarLabel: "Search",
          tabBarIcon: tabIcon("search-outline"),
        }}
      />
      <Tabs.Screen
        name="library"
        options={{
          tabBarLabel: "Library",
          href: "/library",
          tabBarIcon: tabIcon("bookmark-outline"),
        }}
      />
    </Tabs>
  )
}
