'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const originalBanners = [
  ['TURRY-subs-20s', 'Плати по всему миру · Подписки'],
  ['TURRY-trips-20s', 'Плати по всему миру · Путешествия'],
  ['T-Bank-Premium-lounge-20s', 'Т-Банк Premium · Бизнес-залы'],
  ['T-Bank-Premium-insurance-20s', 'Т-Банк Premium · Страховка'],
];
const bundled = [
  ...originalBanners,
  ['TURRY-telegram-20s', 'Турри и Ллекса · Telegram'],
  ['TURRY-max-20s', 'Турри и Ллекса · MAX'],
].map(([id, name]) => ({ id, name, url: '/assets/ads/' + id + '.webm', video: true }));
const extensions = ['webm', 'mp4', 'gif', 'png', 'jpg', 'jpeg', 'webp'];
const defaults = { enabled: true, side: 'right', mode: 'ordered', duration: 20, interval: 300, queue: bundled.map(b => b.id) };

function createAdvertising(dir) {
  const settingsFile = path.join(dir, 'settings', 'advertising.json');
  const mediaDir = path.join(dir, 'assets', 'ads');
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') console.warn('TChat: ошибка чтения настроек рекламы', error.message); }
  let uploads = Array.isArray(saved?.uploads) ? saved.uploads.filter(b =>
    b && /^[a-f0-9-]{36}$/.test(b.id) && extensions.includes(b.ext) && typeof b.name === 'string') : [];
  const library = () => bundled.concat(uploads.map(b => ({
    id: b.id, name: b.name, url: '/assets/ads/' + b.id + '.' + b.ext, video: ['mp4', 'webm'].includes(b.ext),
  })));
  function seconds(value, fallback, min) {
    return Number.isInteger(value) && value >= min && value <= 86400 ? value : fallback;
  }
  function normalize(input) {
    const ids = new Set(library().map(b => b.id));
    return {
      enabled: typeof input.enabled === 'boolean' ? input.enabled : defaults.enabled,
      side: input.side === 'left' ? 'left' : 'right',
      mode: input.mode === 'random' ? 'random' : 'ordered',
      duration: seconds(input.duration, defaults.duration, 1), interval: seconds(input.interval, defaults.interval, 0),
      queue: (Array.isArray(input.queue) ? input.queue : defaults.queue).filter(id => ids.has(id)),
    };
  }
  const previousQueue = saved?.config?.queue;
  const hadOriginalDefaultQueue = saved?.version === undefined &&
    Array.isArray(previousQueue) && previousQueue.length === originalBanners.length &&
    originalBanners.every(([id], index) => previousQueue[index] === id);
  let config = normalize(hadOriginalDefaultQueue ? { ...saved.config, queue: defaults.queue } : saved?.config || defaults);
  const state = () => ({ ...config, queue: [...config.queue], library: library() });
  function persist(next, files) {
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    const tmp = settingsFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, config: next, uploads: files }, null, 2));
    fs.renameSync(tmp, settingsFile);
    config = next;
    uploads = files;
    return state();
  }
  async function importFile(source) {
    const ext = path.extname(source).slice(1).toLowerCase();
    if (!extensions.includes(ext)) throw new Error('Неподдерживаемый формат баннера');
    const id = randomUUID();
    const file = { id, ext, name: path.parse(source).name };
    const dest = path.join(mediaDir, id + '.' + ext);
    await fs.promises.mkdir(mediaDir, { recursive: true });
    try {
      await fs.promises.copyFile(source, dest, fs.constants.COPYFILE_EXCL);
      return persist(config, [...uploads, file]);
    } catch (error) {
      await fs.promises.rm(dest, { force: true }).catch(() => {});
      throw error;
    }
  }
  return { state, save: input => persist(normalize(input), uploads), importFile };
}
module.exports = { createAdvertising, extensions, bundled, defaults };
