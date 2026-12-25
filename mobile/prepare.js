const fs = require('node:fs');
const path = require('node:path');
const { appUrl } = require('./settings');

const www = path.join(__dirname, 'www');
fs.mkdirSync(www, { recursive: true });
const page = fs.readFileSync(path.join(__dirname, 'offline.template.html'), 'utf8').replaceAll('__APP_URL__', appUrl);
for (const name of ['index.html', 'offline.html']) fs.writeFileSync(path.join(www, name), page);
