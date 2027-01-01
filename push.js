// Instant background push through the Expo Push Service (delivered over FCM on Android).
// Each phone saves its Expo push token in every shared space. When the assignee ticks
// an item, the assignee phone sends a push request to the assigner's token.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { db } from './firebase';
import { setupNotifications } from './notifications';
import { withTimeout } from './helpers';
import { EAS_PROJECT_ID } from './pushConfig';

const TOKEN_KEY = 'tp_push_token';
const REG_KEY = 'tp_push_reg_v1';
const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';

export function pushConfigured() {
  return !!EAS_PROJECT_ID && String(EAS_PROJECT_ID).trim().length > 10;
}

export async function getSavedPushToken() {
  try {
    return (await AsyncStorage.getItem(TOKEN_KEY)) || '';
  } catch (e) {
    return '';
  }
}

// Gets this phone's Expo push token and stores it in every space it belongs to.
// Returns the token, or '' when push is off or not available.
export async function registerPush(settings) {
  if (!settings || !settings.meId || !settings.selfSpace || !pushConfigured()) return '';
  try {
    // Creates the Android channel and asks for notification permission.
    const ok = await setupNotifications();
    if (!ok) return '';
    const res = await Notifications.getExpoPushTokenAsync({ projectId: EAS_PROJECT_ID });
    const token = res && res.data ? String(res.data) : '';
    if (!token) return '';
    await AsyncStorage.setItem(TOKEN_KEY, token);
    const spaces = [settings.selfSpace].concat((settings.pairs || []).map((p) => p.space));
    // Skip the network work when this token is already saved for these lists.
    const sig = token + '|' + spaces.join(',');
    const prev = await AsyncStorage.getItem(REG_KEY).catch(() => null);
    if (prev === sig) return token;
    const done = await Promise.all(
      spaces.map((sp) =>
        withTimeout(
          setDoc(doc(db, 'spaces', sp, 'meta', 'push'), { [settings.meId]: token }, { merge: true }),
          6000
        )
          .then((r) => r !== 'timeout')
          .catch(() => false)
      )
    );
    // Until every space can reach this phone, keep push off so local alerts still fire.
    if (!done.every(Boolean)) return '';
    await AsyncStorage.setItem(REG_KEY, sig).catch(() => {});
    return token;
  } catch (e) {
    return '';
  }
}

// Sends an instant push to one user's token in one space. Never throws.
export async function sendPush(space, userId, title, body, data) {
  if (!pushConfigured() || !space || !userId) return false;
  try {
    const snap = await withTimeout(getDoc(doc(db, 'spaces', space, 'meta', 'push')), 5000);
    if (snap === 'timeout' || !snap.exists()) return false;
    const token = snap.data()[userId];
    if (!token) return false;
    const res = await withTimeout(
      fetch(EXPO_PUSH_URL, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          to: token,
          title,
          body,
          sound: 'default',
          priority: 'high',
          channelId: 'reminders',
          data: Object.assign({ space }, data || {}),
        }),
      })
    );
    return res !== 'timeout' && res.ok;
  } catch (e) {
    return false;
  }
}
