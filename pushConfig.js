// Expo push settings for instant background notifications.
// The project ID is not a secret, but it stays out of the code.
// Set it in the build environment:
//   - GitHub repo > Settings > Secrets and variables > Actions > secret EXPO_PUBLIC_EAS_PROJECT_ID
//   - or a local .env file: EXPO_PUBLIC_EAS_PROJECT_ID=your-project-id
// Push stays off while it is empty, and the app keeps using local notifications.
const fromEnv = process.env.EXPO_PUBLIC_EAS_PROJECT_ID || '';
export const EAS_PROJECT_ID = String(fromEnv).trim();
