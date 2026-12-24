// Automatic app update. Checks GitHub releases, downloads the new APK, and
// opens the Android installer. Runs in the background task and in the app.
// Android asks for one tap on "Install" for a normal app, so the update opens
// the installer and posts a notification when the app is in the background.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';
import * as IntentLauncher from 'expo-intent-launcher';
import * as Notifications from 'expo-notifications';
import appConfig from './app.json';

const UPDATE_REPO = 'alialeem01/taskpair';
const PENDING_KEY = 'tp_update_pending_v1';
const LAST_CHECK_KEY = 'tp_update_last_check_v1';
const CHECK_EVERY_MS = 60 * 60 * 1000;
const APK_MIN_BYTES = 1024 * 1024;

export const APP_VERSION = appConfig.expo.version;
export const UPDATE_PAGE = `https://github.com/${UPDATE_REPO}/releases/latest`;

// Returns true when version string a is newer than version string b.
export function isNewer(a, b) {
  const pa = String(a).replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x > y;
  }
  return false;
}

// Asks GitHub for the latest published release. Returns null when there is no
// release or no APK file in it. Throws when the network or server fails.
export async function fetchLatestRelease() {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const res = await fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Dovo-Android' },
      signal: ctrl.signal,
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Server replied ${res.status}`);
    const rel = await res.json();
    const version = String(rel.tag_name || '').replace(/^v/i, '');
    if (!version) return null;
    const apk = (rel.assets || []).find((a) => /\.apk$/i.test(a.name || ''));
    if (!apk || !apk.browser_download_url) return null;
    return {
      version,
      url: apk.browser_download_url,
      pageUrl: rel.html_url || UPDATE_PAGE,
      notes: (rel.body || '').trim(),
    };
  } finally {
    clearTimeout(timer);
  }
}

// Reads the downloaded update saved by an earlier check, if its file is still there.
export async function getPendingUpdate() {
  try {
    const raw = await AsyncStorage.getItem(PENDING_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw);
    if (!p || !p.version || !p.uri) return null;
    if (!isNewer(p.version, APP_VERSION)) return null;
    const info = await FileSystem.getInfoAsync(p.uri);
    if (!info.exists || (info.size || 0) < APK_MIN_BYTES) return null;
    return p;
  } catch (e) {
    return null;
  }
}

export async function savePendingUpdate(pending) {
  try {
    await AsyncStorage.setItem(PENDING_KEY, JSON.stringify(pending));
  } catch (e) {
    // The update still installs now. The next open will check again.
  }
}

// Downloads the APK to the app files folder. onProgress gets 0 to 100.
export async function downloadApk(url, version, onProgress) {
  if (!FileSystem.documentDirectory) throw new Error('Storage is not available on this phone.');
  const fileUri = FileSystem.documentDirectory + 'pairlist-update.apk';
  try {
    await FileSystem.deleteAsync(fileUri, { idempotent: true });
  } catch (e) {}
  const resumable = FileSystem.createDownloadResumable(url, fileUri, {}, (p) => {
    if (!onProgress) return;
    const total = p.totalBytesExpectedToWrite;
    if (total > 0) onProgress(Math.min(100, Math.round((p.totalBytesWritten / total) * 100)));
  });
  const res = await resumable.downloadAsync();
  if (!res || !res.uri) throw new Error('The download did not finish.');
  const info = await FileSystem.getInfoAsync(res.uri);
  if (!info.exists || (info.size || 0) < APK_MIN_BYTES) {
    throw new Error('The downloaded file is empty. Try again.');
  }
  return res.uri;
}

// Opens the Android installer for a downloaded APK file.
export async function installApk(uri) {
  const contentUri = await FileSystem.getContentUriAsync(uri);
  await IntentLauncher.startActivityAsync('android.intent.action.VIEW', {
    data: contentUri,
    type: 'application/vnd.android.package-archive',
    flags: 1,
  });
}

// Posts a notification that opens the installer when tapped. Used when the
// download finishes in the background and no screen is open.
export async function notifyUpdateReady(pending) {
  if (!pending || !pending.uri) return;
  try {
    await Notifications.scheduleNotificationAsync({
      content: {
        title: 'Update ready',
        body: `Dovo ${pending.version} is downloaded. Tap to install.`,
        sound: 'default',
        data: { updateVersion: pending.version, updateApk: pending.uri },
      },
      trigger: { channelId: 'reminders' },
    });
  } catch (e) {
    // Notifications may be off. The app installs the saved file when it opens.
  }
}

// Checks for a new release and downloads it. Never throws.
// Returns { pending, downloaded }. downloaded is true only when a file was
// saved by this call.
export async function checkAndDownloadUpdate(opts) {
  const options = opts || {};
  const existing = await getPendingUpdate();
  if (existing) return { pending: existing, downloaded: false };
  if (!options.force) {
    try {
      const raw = await AsyncStorage.getItem(LAST_CHECK_KEY);
      const last = raw ? parseInt(raw, 10) || 0 : 0;
      if (last && Date.now() - last < CHECK_EVERY_MS) {
        return { pending: null, downloaded: false, skipped: true };
      }
    } catch (e) {}
  }
  let rel = null;
  try {
    rel = await fetchLatestRelease();
  } catch (e) {
    return { pending: null, downloaded: false };
  }
  if (!rel || !isNewer(rel.version, APP_VERSION)) {
    try {
      await AsyncStorage.setItem(LAST_CHECK_KEY, String(Date.now()));
    } catch (e) {}
    return { pending: null, downloaded: false };
  }
  try {
    const uri = await downloadApk(rel.url, rel.version, options.onProgress);
    const pending = { version: rel.version, url: rel.url, pageUrl: rel.pageUrl, uri, checkedAt: Date.now() };
    await savePendingUpdate(pending);
    try {
      await AsyncStorage.setItem(LAST_CHECK_KEY, String(Date.now()));
    } catch (e) {}
    return { pending, downloaded: true };
  } catch (e) {
    return { pending: null, downloaded: false };
  }
}

// Background task entry: checks, downloads, and tells the user when ready.
export async function runAutoUpdate() {
  try {
    const r = await checkAndDownloadUpdate();
    if (r.pending && r.downloaded) await notifyUpdateReady(r.pending);
    return r.pending;
  } catch (e) {
    return null;
  }
}
