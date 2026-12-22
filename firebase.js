import { AppState } from 'react-native';
import { initializeApp, getApps, getApp } from 'firebase/app';
import { initializeFirestore, getFirestore, enableNetwork } from 'firebase/firestore';
import { firebaseConfig } from './firebaseConfig';

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);

// Long polling is the reliable transport on React Native.
let db;
try {
  db = initializeFirestore(app, { experimentalForceLongPolling: true });
} catch (e) {
  // Already initialised (fast refresh). Reuse it.
  db = getFirestore(app);
}

// Reconnect at once when the app comes back to the screen.
AppState.addEventListener('change', (st) => {
  if (st === 'active') enableNetwork(db).catch(() => {});
});

export { db };
