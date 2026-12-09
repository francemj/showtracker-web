import React, { useEffect, useState } from "react"
import {
  View,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  Alert,
  Image,
  Linking,
  Platform,
  ScrollView,
} from "react-native"
import { Text, ActivityIndicator } from "react-native-paper"
import { useRouter } from "expo-router"
import { useMutation } from "@tanstack/react-query"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { apiRequest } from "@showtracker/api-client"
import { useAuth } from "../lib/auth"
import {
  enableEpisodeReminders,
  hasNotificationPermission,
} from "../lib/notifications"
import { startReminderRefresh } from "../lib/reminderRefresh"
import { LegalLinks, SITE } from "../components/LegalLinks"
import {
  useAppTheme,
  STATUS_COLORS,
  SERIF,
  SANS,
  SANS_600,
  SANS_700,
} from "../lib/theme"
import { CONTENT_MAX_WIDTH, SCREEN_PADDING } from "../lib/layout"

export default function ProfileScreen() {
  const router = useRouter()
  const t = useAppTheme()
  const insets = useSafeAreaInsets()
  const {
    user,
    logout,
    refreshUser,
    addPasskey,
    passkeysSupported,
    hasLocalPasskey,
  } = useAuth()
  const destructive = STATUS_COLORS.stopped.light.solid

  // A name equal to the email shows up twice — under the avatar and inside the
  // field you're meant to fill in. Treat it as empty and let the placeholder
  // do its job.
  const [name, setName] = useState(
    user?.name && user.name !== user.email ? user.name : ""
  )
  const [picture, setPicture] = useState(user?.picture ?? "")
  const [pushEnabled, setPushEnabled] = useState<boolean | null>(null)
  const [enrolling, setEnrolling] = useState(false)

  useEffect(() => {
    hasNotificationPermission().then(setPushEnabled)
  }, [])

  const enrollPasskey = async () => {
    setEnrolling(true)
    try {
      await addPasskey()
      Alert.alert(
        "Face ID is ready",
        "Next time you sign in you can use Face ID instead of your password."
      )
    } catch (e) {
      // Dismissing the system sheet is a deliberate "not now", not a failure.
      const message = e instanceof Error ? e.message : ""
      if (!/cancel|abort|UserCancelled|NotAllowed/i.test(message)) {
        Alert.alert("Couldn't add a passkey", message || "Please try again.")
      }
    } finally {
      setEnrolling(false)
    }
  }

  const enablePush = async () => {
    const granted = await enableEpisodeReminders()
    setPushEnabled(granted)
    if (granted) startReminderRefresh().catch(() => {})
    if (!granted) {
      Alert.alert(
        "Notifications are off",
        Platform.OS === "ios"
          ? "iOS only asks once. To turn them on, open Settings › ShowTracker › Notifications."
          : "To turn them on, open Settings › Apps › ShowTracker › Notifications."
      )
    }
  }

  const updateProfile = useMutation({
    mutationFn: () =>
      apiRequest("PATCH", "/api/user/profile", { name, picture }),
    onSuccess: () => refreshUser(),
    onError: () =>
      Alert.alert("Error", "Failed to update profile. Please try again."),
  })

  const deleteAccount = useMutation({
    mutationFn: () => apiRequest("DELETE", "/api/user"),
    onSuccess: () => logout(),
    onError: () =>
      Alert.alert("Error", "Failed to delete account. Please try again."),
  })

  const confirmDelete = () => {
    Alert.alert(
      "Delete your account?",
      "This will permanently delete your account, library, and watch history. This action cannot be undone.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete Account",
          style: "destructive",
          onPress: () => deleteAccount.mutate(),
        },
      ]
    )
  }

  return (
    <View style={[styles.container, { backgroundColor: t.bg }]}>
      <View style={[styles.header, { paddingTop: insets.top + 12 }]}>
        <TouchableOpacity
          onPress={() => router.back()}
          style={styles.backBtn}
          activeOpacity={0.8}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <Text style={[styles.backBtnText, { color: t.fg }]}>‹</Text>
        </TouchableOpacity>
        <Text style={[styles.title, { color: t.fg }]}>Profile</Text>
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.avatarRow}>
          {picture ? (
            <Image source={{ uri: picture }} style={styles.avatar} />
          ) : (
            <View
              style={[
                styles.avatar,
                styles.avatarFallback,
                { backgroundColor: t.surfaceAlt },
              ]}
            >
              <Text style={[styles.avatarFallbackText, { color: t.fgMuted }]}>
                {name?.charAt(0).toUpperCase() || "?"}
              </Text>
            </View>
          )}
          <Text style={[styles.email, { color: t.fgMuted }]}>
            {user?.email}
          </Text>
        </View>

        <Text style={[styles.label, { color: t.fgMuted }]}>Name</Text>
        <TextInput
          style={[
            styles.input,
            { color: t.fg, borderColor: t.border, backgroundColor: t.surface },
          ]}
          value={name}
          onChangeText={setName}
          placeholder="Your name"
          placeholderTextColor={t.fgFaint}
        />

        <Text style={[styles.label, { color: t.fgMuted }]}>Avatar URL</Text>
        <TextInput
          style={[
            styles.input,
            { color: t.fg, borderColor: t.border, backgroundColor: t.surface },
          ]}
          value={picture}
          onChangeText={setPicture}
          placeholder="https://…"
          placeholderTextColor={t.fgFaint}
          autoCapitalize="none"
          autoCorrect={false}
        />

        <TouchableOpacity
          style={[
            styles.saveBtn,
            { backgroundColor: t.accent },
            (updateProfile.isPending || !name.trim() || !picture.trim()) &&
              styles.btnDisabled,
          ]}
          onPress={() => updateProfile.mutate()}
          disabled={updateProfile.isPending || !name.trim() || !picture.trim()}
          activeOpacity={0.85}
        >
          {updateProfile.isPending ? (
            <ActivityIndicator size="small" color="#fff" />
          ) : (
            <Text style={styles.saveBtnText}>Save Changes</Text>
          )}
        </TouchableOpacity>

        {pushEnabled === false && (
          <TouchableOpacity
            style={[styles.notifyBtn, { borderColor: t.border }]}
            onPress={enablePush}
            activeOpacity={0.85}
          >
            <Text style={[styles.notifyBtnText, { color: t.fg }]}>
              Turn on episode notifications
            </Text>
            <Text style={[styles.notifyBtnHint, { color: t.fgMuted }]}>
              A heads-up on the morning a show you follow has a new episode.
            </Text>
          </TouchableOpacity>
        )}

        {passkeysSupported && !hasLocalPasskey && (
          <TouchableOpacity
            style={[styles.notifyBtn, { borderColor: t.border }]}
            onPress={enrollPasskey}
            disabled={enrolling}
            activeOpacity={0.85}
          >
            <Text style={[styles.notifyBtnText, { color: t.fg }]}>
              {enrolling ? "Waiting for your device…" : "Sign in with Face ID"}
            </Text>
            <Text style={[styles.notifyBtnHint, { color: t.fgMuted }]}>
              Use Face ID or your device passcode instead of typing a password.
              Your password still works as a fallback.
            </Text>
          </TouchableOpacity>
        )}

        {/* Reading an export file is a web job; the app sends you there. */}
        <TouchableOpacity
          style={[styles.notifyBtn, { borderColor: t.border }]}
          onPress={() => Linking.openURL(`${SITE}/import`)}
          accessibilityRole="link"
          activeOpacity={0.85}
        >
          <Text style={[styles.notifyBtnText, { color: t.fg }]}>
            Import from Trakt or TV Time
          </Text>
          <Text style={[styles.notifyBtnHint, { color: t.fgMuted }]}>
            Opens the website, where you can upload your export.
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.signOutBtn, { borderColor: t.border }]}
          onPress={logout}
          activeOpacity={0.85}
        >
          <Text style={[styles.signOutBtnText, { color: t.fg }]}>Sign Out</Text>
        </TouchableOpacity>

        <View style={[styles.dangerZone, { borderColor: destructive }]}>
          <Text style={[styles.dangerTitle, { color: t.fg }]}>Danger Zone</Text>
          <Text style={[styles.dangerDescription, { color: t.fgMuted }]}>
            Permanently delete your account and all associated data, including
            your library, watch history, and ratings.
          </Text>
          <TouchableOpacity
            style={[styles.deleteBtn, { borderColor: destructive }]}
            onPress={confirmDelete}
            disabled={deleteAccount.isPending}
            activeOpacity={0.85}
          >
            {deleteAccount.isPending ? (
              <ActivityIndicator size="small" color={destructive} />
            ) : (
              <Text style={[styles.deleteBtnText, { color: destructive }]}>
                Delete Account
              </Text>
            )}
          </TouchableOpacity>
        </View>

        <LegalLinks />
      </ScrollView>
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 22,
    paddingBottom: 16,
    gap: 14,
  },
  backBtn: {
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
  },
  backBtnText: {
    fontSize: 28,
    lineHeight: 28,
  },
  title: {
    fontFamily: SERIF,
    fontSize: 32,
    letterSpacing: -0.5,
  },
  content: {
    paddingHorizontal: SCREEN_PADDING,
    paddingTop: 8,
    // A 1400pt-wide input for an email address, with the bottom half of the
    // screen empty, is what a phone layout does when nobody caps it.
    width: "100%",
    maxWidth: CONTENT_MAX_WIDTH + SCREEN_PADDING * 2,
    alignSelf: "center",
    paddingBottom: 40,
  },
  avatarRow: {
    alignItems: "center",
    gap: 10,
    marginBottom: 28,
  },
  avatar: {
    width: 72,
    height: 72,
    borderRadius: 36,
  },
  avatarFallback: {
    alignItems: "center",
    justifyContent: "center",
  },
  avatarFallbackText: {
    fontFamily: SANS_700,
    fontSize: 26,
  },
  email: {
    fontFamily: SANS,
    fontSize: 13,
  },
  label: {
    fontFamily: SANS_600,
    fontSize: 11,
    letterSpacing: 0.4,
    textTransform: "uppercase",
    marginBottom: 6,
    marginTop: 16,
  },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontFamily: SANS,
    fontSize: 14.5,
  },
  saveBtn: {
    marginTop: 24,
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  btnDisabled: {
    opacity: 0.5,
  },
  saveBtnText: {
    fontFamily: SANS_700,
    fontSize: 14.5,
    color: "#fff",
  },
  notifyBtn: {
    marginTop: 24,
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 14,
    paddingHorizontal: 16,
    gap: 4,
  },
  notifyBtnText: {
    fontFamily: SANS_600,
    fontSize: 14.5,
  },
  notifyBtnHint: {
    fontFamily: SANS,
    fontSize: 12.5,
    lineHeight: 17,
  },
  signOutBtn: {
    marginTop: 12,
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  signOutBtnText: {
    fontFamily: SANS_600,
    fontSize: 14.5,
  },
  dangerZone: {
    marginTop: 32,
    marginBottom: 24,
    borderWidth: 1,
    borderRadius: 12,
    padding: 16,
  },
  dangerTitle: {
    fontFamily: SANS_700,
    fontSize: 15,
    marginBottom: 6,
  },
  dangerDescription: {
    fontFamily: SANS,
    fontSize: 13,
    lineHeight: 18,
    marginBottom: 14,
  },
  deleteBtn: {
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  deleteBtnText: {
    fontFamily: SANS_700,
    fontSize: 14,
  },
})
