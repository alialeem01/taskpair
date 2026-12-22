# Dovo instant push setup (Firebase + Expo)

Instant push uses the Expo Push Service. It sends to Android through Firebase Cloud Messaging (FCM).
After setup, the assignee gets a notification in seconds when a task is created, and the creator gets one when an item is checked or the task is completed. The app must be closed on the phone that gets the alert.

Never send private keys, service account files, or `google-services.json` in chat.
You put them in the GitHub repo secrets and on the Expo website yourself.

The code is ready. Push stays off until you do these browser steps and we build a new APK.

Current status (December 2026): these steps are done. The Expo project is `@alialeem/taskpair`.
Its Project ID is in `app.json` (`extra.eas.projectId`). The FCM V1 service account key is uploaded to Expo.
Both GitHub secrets are set. Use this guide again only if you change the Firebase project or the Expo account.

## 1. Firebase console (https://console.firebase.google.com)

Use your Firebase project (for example `checklist-app-3c6a4`), or create one.

1. Open Project settings (gear) > General > Your apps > Add app > Android.
2. Android package name: `com.taskpair.app`. Nickname: `Dovo`. Tap Register app.
3. Tap Download `google-services.json`. The file goes to your computer only. Keep it there.
4. Open Project settings > Service accounts > Generate new private key > Generate key. Save this JSON file on your computer. Keep it private.
5. Open Project settings > Cloud Messaging. Make sure Cloud Messaging API (V1) is enabled.

## 2. Expo (https://expo.dev)

1. Sign in or create a free Expo account.
2. Create a project (any name, for example `dovo`).
3. Open the project > Project settings > General > copy the Project ID (a UUID like `1a2b3c4d-...`).
4. Open the project > Credentials > Android > FCM V1 service account key > Upload. Upload the service account JSON from Firebase step 4. This upload goes straight to Expo. Do not send the file anywhere else. You can also do this from the terminal with `eas credentials -p android`: Google Service Account > Push Notifications (FCM V1) > Upload a new service account key.

## 3. GitHub repo secrets (https://github.com/alialeem01/taskpair/settings/secrets/actions)

Open Settings > Secrets and variables > Actions > New repository secret. Add these two secrets:

1. `GOOGLE_SERVICES_JSON`: open `google-services.json` in Notepad, copy all of the text, and paste it as the secret value.
2. `EXPO_PUBLIC_EAS_PROJECT_ID`: paste the Expo Project ID from step 2.3.

The GitHub Actions build reads these secrets. It writes `google-services.json` and the project ID during the build. They never go into the code or chat.
Both files are in `.gitignore`, so a local copy is never committed.

## 4. Build and test

1. Open https://github.com/alialeem01/taskpair/actions > Build Android APK > Run workflow (branch `main`). Or tell me the secrets are set, and I push a new version.
2. Install the new APK on both phones. Open Dovo and allow notifications.
3. Open Settings > Notifications. It must say "Instant push is on for this phone."
4. Close Dovo on the assigner phone.
5. Create a task or checklist on the other phone for the assigner. The assigner phone gets the notification within seconds.
6. Close Dovo on the creator phone. Check an item or complete the task on the assignee phone. The creator phone gets the notification within seconds.

If push does not arrive, the app still uses the 15 minute background check.
