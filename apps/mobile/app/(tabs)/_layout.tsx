import React, { useEffect } from "react"
import { AppState, useColorScheme } from "react-native"
import { Tabs, Redirect, useRouter } from "expo-router"
import { Ionicons } from "@expo/vector-icons"
import * as Notifications from "expo-notifications"
import { useAuth } from "../../lib/auth"
import {
  cancelEpisodeReminders,
  hasNotificationPermission,
  refreshEpisodeReminders,
} from "../../lib/notifications"
import {
  startReminderRefresh,
  stopReminderRefresh,
} from "../../lib/reminderRefresh"
import { COLORS, SANS_600 } from "../../lib/theme"

// The tab bar types its tint as ColorValue, which admits numbers and null, but
// it only ever passes back the theme strings set in screenOptions below.
function tabIcon(name: React.ComponentProps<typeof Ionicons>["name"]) {
  return function TabIcon({ color, size }: { color: unknown; size: number }) {
    return <Ionicons name={name} size={size} color={color as string} />
  }
}

export default function TabLayout() {
  const { user, isLoading } = useAuth()
  const router = useRouter()
  const scheme = useColorScheme()
  const t = scheme === "dark" ? COLORS.dark : COLORS.light

  // Keep episode reminders current for someone who has allowed notifications:
  // on open, whenever the app comes back to the foreground, and in the
  // background between. The permission prompt itself lives on Profile, behind
  // a control the user pressed -- asking cold on first open spends the one
  // prompt iOS allows on no context at all.
  useEffect(() => {
    if (!user) return
    const refresh = () => {
      refreshEpisodeReminders().catch(() => {})
    }
    refresh()
    hasNotificationPermission().then((granted) => {
      if (granted) startReminderRefresh().catch(() => {})
    })
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") refresh()
    })
    return () => subscription.remove()
  }, [user])

  // Signing out must not leave reminders for an account that's gone. Waiting
  // for isLoading matters: at launch there is no user yet either, and clearing
  // then would wipe reminders every time the app starts offline.
  useEffect(() => {
    if (isLoading || user) return
    cancelEpisodeReminders().catch(() => {})
    stopReminderRefresh().catch(() => {})
  }, [isLoading, user])

  // Tapping a reminder opens its show. The response outlives this screen, so
  // it's cleared once handled; otherwise remounting would open it again.
  const tapped = Notifications.useLastNotificationResponse()
  useEffect(() => {
    if (!user || !tapped) return
    if (tapped.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) {
      return
    }
    const showId = tapped.notification.request.content.data?.showId
    if (typeof showId !== "string") return
    Notifications.clearLastNotificationResponse()
    router.push(`/shows/${showId}`)
  }, [tapped, user, router])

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
