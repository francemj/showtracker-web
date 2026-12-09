import * as BackgroundTask from "expo-background-task"
import * as TaskManager from "expo-task-manager"
import { refreshEpisodeReminders } from "./notifications"
import { refreshShowStatuses } from "./statusValidation"

// Reminders only cover the next two weeks, so someone who doesn't open the app
// for longer than that would hear nothing -- exactly when a reminder matters
// most. This keeps the window moving without them.
const TASK = "refresh-episode-reminders"

// Defined at module scope: when the system wakes the app to run this there is
// no UI, and the task has to exist as soon as the bundle loads.
TaskManager.defineTask(TASK, async () => {
  try {
    // Asks the server to refresh followed shows from the provider. That work
    // finishes after this run, so new air dates reach the next run's plan.
    await refreshShowStatuses()
    await refreshEpisodeReminders()
    return BackgroundTask.BackgroundTaskResult.Success
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed
  }
})

export async function startReminderRefresh(): Promise<void> {
  if (await TaskManager.isTaskRegisteredAsync(TASK)) return
  // Minutes. The system treats it as a floor and picks the actual time.
  await BackgroundTask.registerTaskAsync(TASK, { minimumInterval: 12 * 60 })
}

export async function stopReminderRefresh(): Promise<void> {
  if (!(await TaskManager.isTaskRegisteredAsync(TASK))) return
  await BackgroundTask.unregisterTaskAsync(TASK)
}
