// Fix for expo-background-task 58.0.15 on SDK 58.
// In release builds, R8 removes constructors that WorkManager creates by reflection.
// Without them the app crashes at launch before React Native starts.
// Expo fixed this in expo-background-task 59.0.2 (PR #52414). This plugin adds
// the same keep rules to the generated android/app/proguard-rules.pro.
const fs = require('fs');
const path = require('path');
const { withDangerousMod } = require('expo/config-plugins');

const MARK = 'androidx.room.RoomDatabase';
const RULES = [
  '',
  '# WorkManager creates its Room database and input mergers by reflection, so keep their no-arg constructors.',
  '-keep class * extends androidx.room.RoomDatabase { <init>(); }',
  '-keep class * extends androidx.work.InputMerger { <init>(); }',
  '',
].join('\n');

module.exports = function withWorkManagerKeepRules(config) {
  return withDangerousMod(config, [
    'android',
    async (cfg) => {
      const file = path.join(cfg.modRequest.platformProjectRoot, 'app', 'proguard-rules.pro');
      let text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
      if (!text.includes(MARK)) {
        if (text && !text.endsWith('\n')) text += '\n';
        fs.writeFileSync(file, text + RULES);
      }
      return cfg;
    },
  ]);
};
