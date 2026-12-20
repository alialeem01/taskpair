// Adds Firebase Cloud Messaging config to Android only when google-services.json exists.
// Everything else comes from app.json.
const fs = require('fs');
const path = require('path');
const appJson = require('./app.json');

module.exports = ({ config }) => {
  const expo = Object.assign({}, appJson.expo, config && config.expo ? config.expo : {});
  const gsPath = path.join(__dirname, 'google-services.json');
  if (fs.existsSync(gsPath)) {
    expo.android = Object.assign({}, expo.android, { googleServicesFile: './google-services.json' });
  }
  return expo;
};
