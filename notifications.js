import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

const CHANNEL = 'reminders';

const T = Notifications.SchedulableTriggerInputTypes || {
  DAILY: 'daily',
  WEEKLY: 'weekly',
  MONTHLY: 'monthly',
  DATE: 'date',
  TIME_INTERVAL: 'timeInterval',
};

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

// Creates the Android channel and asks for permission. Returns true if granted.
export async function setupNotifications() {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(CHANNEL, {
      name: 'Task reminders',
      importance: Notifications.AndroidImportance.MAX,
      vibrationPattern: [0, 250, 250, 250],
      sound: 'default',
    });
  }
  const current = await Notifications.getPermissionsAsync();
  let status = current.status;
  if (status !== 'granted') {
    const asked = await Notifications.requestPermissionsAsync();
    status = asked.status;
  }
  return status === 'granted';
}

async function doSync(tasks, myId) {
  await Notifications.cancelAllScheduledNotificationsAsync();
  const now = Date.now();
  for (const t of tasks) {
    if (!t.remindAt || t.assigneeId !== myId) continue;
    const repeat = t.repeat || 'none';
    if (repeat === 'none' && (t.done || t.remindAt <= now)) continue;

    const when = new Date(t.remindAt);
    const hour = when.getHours();
    const minute = when.getMinutes();
    let trigger;
    if (repeat === 'daily') {
      trigger = { type: T.DAILY, hour, minute, channelId: CHANNEL };
    } else if (repeat === 'weekly') {
      trigger = { type: T.WEEKLY, weekday: when.getDay() + 1, hour, minute, channelId: CHANNEL };
    } else if (repeat === 'monthly') {
      // expo validates day against the current month unless month is set; it drops month after that.
      trigger = { type: T.MONTHLY, day: when.getDate(), month: when.getMonth(), hour, minute, channelId: CHANNEL };
    } else {
      trigger = { type: T.DATE, date: when, channelId: CHANNEL };
    }

    const body = t.notes ? t.notes : t.createdBy ? `From ${t.createdBy}` : 'Task reminder';
    try {
      const first = (t.items || [])[0];
      const label = t.title || (first && first.text) || 'Task reminder';
      await Notifications.scheduleNotificationAsync({
        content: { title: label, body, sound: 'default', data: { taskId: t.id } },
        trigger,
      });
    } catch (e) {
      console.warn('Could not schedule reminder for', t.id, e && e.message);
    }
  }
}

// Calls run one after another so two syncs never overlap and duplicate alarms.
let chain = Promise.resolve();
export function syncReminders(tasks, myId) {
  chain = chain.then(() => doSync(tasks, myId)).catch(() => {});
  return chain;
}

// Message ids that already got an alert (instant push or local), so a message alerts once.
const alertedMsgs = new Set();
export function notePushMessage(id) {
  if (id) alertedMsgs.add(String(id));
}
export function pushMessageSeen(id) {
  return !!id && alertedMsgs.has(String(id));
}

// Immediate notification (new task arrived while the app is open).
export async function notifyNow(title, body) {
  try {
    await Notifications.scheduleNotificationAsync({
      content: { title, body, sound: 'default' },
      trigger: { channelId: CHANNEL },
    });
  } catch (e) {
    console.warn('notifyNow failed', e && e.message);
  }
}

// Fires in 10 seconds. Used by the "Send test reminder" button.
export async function scheduleTest() {
  await Notifications.scheduleNotificationAsync({
    content: { title: 'Dovo test', body: 'Reminders are working.', sound: 'default' },
    trigger: { type: T.TIME_INTERVAL, seconds: 10, channelId: CHANNEL },
  });
}
