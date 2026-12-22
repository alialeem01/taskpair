// Expo push settings for instant background notifications.
// The project ID is not a secret. The build sets it in app.json (extra.eas.projectId)
// or in the EXPO_PUBLIC_EAS_PROJECT_ID environment variable.
// Push stays off while it is empty, and the app keeps using local notifications.
import Constants from 'expo-constants';

const fromEnv = process.env.EXPO_PUBLIC_EAS_PROJECT_ID || '';
const extra = Constants.expoConfig && Constants.expoConfig.extra;
const fromApp = (extra && extra.eas && extra.eas.projectId) || '';
export const EAS_PROJECT_ID = String(fromEnv || fromApp).trim();
