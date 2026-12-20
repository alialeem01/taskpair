# Duodo push notifications setup (Firebase + Expo)

Instant background push uses the Expo Push Service, which sends to Android through Firebase Cloud Messaging (FCM).

## 1. Firebase console (https://console.firebase.google.com)

Use the existing project `checklist-app-3c6a4`.

1. Project settings (gear) > General > Your apps > Add app > Android.
2. Android package name: `com.taskpair.app`. Nickname: `Duodo`. Tap Register app.
3. Tap Download `google-services.json`. Keep this file.
4. Project settings > Service accounts > Generate new private key > Generate key. Keep this JSON file private.
5. Optional check: Firebase Console > Project settings > Cloud Messaging. Make sure Cloud Messaging API (V1) is enabled.

## 2. Expo (https://expo.dev)

1. Create a free Expo account or sign in.
2. Create a project (any name, for example `duodo`).
3. Open the project > Project settings > General > copy the Project ID (a UUID such as `1a2b3c4d-...`).
4. Paste that ID into `pushConfig.js`:
   `export const EAS_PROJECT_ID = 'your-project-id';`
5. Open Project > Credentials > Android (or Project settings > Credentials) > FCM V1 service account key > Upload. Upload the service account JSON from Firebase step 4.

## 3. Add the Firebase file to the project

1. Copy `google-services.json` into the project root (`TaskPair-android-app/google-services.json`).
2. Commit and push to `main`. GitHub Actions builds the APK and publishes the release.
3. Raise the version in `app.json` (for example 1.5.0 to 1.5.1) if a release with the same version is already published.

`app.config.js` adds `google-services.json` to the Android build automatically when the file exists.

## Test

1. Open Duodo on the assigner phone and allow notifications. It registers its push token.
2. Close Duodo on the assigner phone.
3. Tick an item on the assignee phone. The assigner phone gets the notification within seconds.

If push does not arrive, the app falls back to the 15 minute background check.
