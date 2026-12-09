import * as Notifications from "expo-notifications"
import { Platform } from "react-native"
import { apiRequest, type ApiError } from "@showtracker/api-client"
import {
  planReminders,
  REMINDER_ID_PREFIX,
  type UpcomingEpisode,
} from "@showtracker/shared"

// Episode reminders are local notifications the phone schedules for itself.
// Air dates are known in advance, so nothing has to be pushed: no push
// service, no device tokens on the server, and the same code works on iOS.

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
})

const CHANNEL_ID = "episodes"

// Android 8+ delivers every notification through a channel. Without one it
// falls back to a default the user can't name or tune, so the only control they
// get is silencing the whole app.
async function ensureAndroidChannel(): Promise<void> {
  if (Platform.OS !== "android") return
  await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
    name: "New episodes",
    description: "A heads-up on the day a show you follow has a new episode.",
    importance: Notifications.AndroidImportance.DEFAULT,
  })
}

export async function hasNotificationPermission(): Promise<boolean> {
  const { status } = await Notifications.getPermissionsAsync()
  return status === "granted"
}

async function pendingReminderIds(): Promise<string[]> {
  const pending = await Notifications.getAllScheduledNotificationsAsync()
  return pending
    .map((n) => n.identifier)
    .filter((id) => id.startsWith(REMINDER_ID_PREFIX))
}

export async function cancelEpisodeReminders(): Promise<void> {
  const ids = await pendingReminderIds()
  await Promise.all(
    ids.map((id) => Notifications.cancelScheduledNotificationAsync(id))
  )
}

/**
 * Brings the pending reminders in line with what the server says airs soon.
 * Safe to call as often as we like: each reminder has a stable id, so
 * scheduling it again replaces it, and only reminders still ahead of now are
 * planned, so one that has already fired never comes back.
 */
export async function refreshEpisodeReminders(): Promise<void> {
  if (!(await hasNotificationPermission())) return

  let upcoming: UpcomingEpisode[]
  try {
    const res = await apiRequest("GET", "/api/user/upcoming-episodes")
    upcoming = await res.json()
  } catch (error) {
    // A session revoked elsewhere shouldn't leave reminders running for an
    // account this phone is no longer signed in to. Anything else (offline,
    // say) keeps the existing reminders, which are still right.
    if ((error as ApiError).status === 401) await cancelEpisodeReminders()
    throw error
  }

  const plan = planReminders(upcoming, new Date())
  const keep = new Set(plan.map((r) => r.id))
  const stale = (await pendingReminderIds()).filter((id) => !keep.has(id))

  await ensureAndroidChannel()
  await Promise.all(
    stale.map((id) => Notifications.cancelScheduledNotificationAsync(id))
  )
  for (const reminder of plan) {
    await Notifications.scheduleNotificationAsync({
      identifier: reminder.id,
      content: {
        title: reminder.title,
        body: reminder.body,
        data: { showId: reminder.showId },
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: reminder.fireAt,
        channelId: CHANNEL_ID,
      },
    })
  }
}

// Called from a control the user pressed, where the prompt has a reason. iOS
// allows exactly one system prompt, and a decline is permanent short of a trip
// to Settings, so nothing asks on its own.
export async function enableEpisodeReminders(): Promise<boolean> {
  const { status: existing } = await Notifications.getPermissionsAsync()
  const status =
    existing === "granted"
      ? existing
      : (await Notifications.requestPermissionsAsync()).status
  if (status !== "granted") return false

  await refreshEpisodeReminders().catch(() => {})
  return true
}
