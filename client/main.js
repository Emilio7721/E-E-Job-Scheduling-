import './views/schedule.js'; // the first screen, so it travels with the app
import { start } from './core/router.js';
import { isNative } from './core/native.js';

if ('serviceWorker' in navigator && !isNative()) navigator.serviceWorker.register('/sw.js').catch(() => {});
start();
