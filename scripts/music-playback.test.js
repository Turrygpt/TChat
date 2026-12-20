const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const vm = require('node:vm');

const widget = fs.readFileSync(require.resolve('../widgets/music.js'), 'utf8');
const youtube = { id: 'yt', platform: 'youtube', status: 'ready', embedUrl: 'https://www.youtube.com/embed/abcdefghijk' };
const vk = { id: 'vk', platform: 'vk', status: 'ready', embedUrl: 'https://vk.com/video_ext.php?oid=-1&id=2' };
const rutube = { id: 'rt', platform: 'rutube', status: 'ready', embedUrl: 'https://rutube.ru/play/embed/123' };

function player({ embedded = false, fetch = () => new Promise(() => {}) } = {}) {
  const socket = new EventEmitter();
  const events = new EventEmitter();
  const commands = [], timers = new Set(), nodes = new Map(), storage = new Map();
  const parent = { postMessage() {} };
  const window = {
    location: { search: embedded ? '?embedded=1' : '', origin: 'http://localhost:3000' },
    addEventListener: events.on.bind(events),
    setTimeout(fn, ms) { const timer = { fn, ms }; timers.add(timer); return timer; },
    setInterval(fn, ms) { const timer = { fn, ms, repeat: true }; timers.add(timer); return timer; },
    clearTimeout: id => timers.delete(id), clearInterval: id => timers.delete(id),
  };
  window.parent = embedded ? parent : window;
  const document = {
    addEventListener() {},
    head: { appendChild() {} },
    createElement: () => ({ set innerHTML(value) { this.value = value; } }),
    querySelector(selector) {
      if (!nodes.has(selector)) nodes.set(selector, {
        dataset: {}, children: [], removeAttribute(attr) { delete this[attr]; },
      });
      return nodes.get(selector);
    },
  };
  const frame = document.querySelector('#musicPlayer');
  frame.contentWindow = { postMessage: data => commands.push(typeof data === 'string' ? JSON.parse(data) : data) };
  const localStorage = { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) };
  vm.runInNewContext(widget, { window, document, localStorage, io: () => socket, fetch, URL, URLSearchParams, clearTimeout: window.clearTimeout });
  return {
    socket, frame, commands, events,
    queue: (...queue) => socket.emit('music:queue', { queue }),
    message: data => events.emit('message', { source: frame.contentWindow, data }),
    allow: allowed => events.emit('message', { source: parent, data: { type: 'tchat:obs-playback', allowed } }),
    tick(ms) {
      for (const timer of [...timers]) {
        if (timer.ms > ms || !timers.has(timer)) continue;
        if (!timer.repeat) timers.delete(timer);
        timer.fn();
      }
    },
  };
}

test('a pending VK API request cannot block other providers', () => {
  const html = fs.readFileSync(require.resolve('../widgets/music.html'), 'utf8');
  assert.doesNotMatch(html, /<script\s+src="https:\/\/vk\.com\/js\/api\/videoplayer\.js"/);
});

test('reconnect restores missed requests, but an older snapshot cannot undo a new queue', async () => {
  const responses = [];
  const p = player({ fetch: () => new Promise(resolve => responses.push(queue => resolve({ json: async () => ({ queue }) }))) });
  p.socket.emit('connect');
  responses.shift()([]);
  await new Promise(setImmediate);
  p.socket.emit('connect');
  assert.equal(responses.length, 1);
  responses.shift()([youtube]);
  await new Promise(setImmediate);
  assert.match(p.frame.src, /youtube/);
  p.socket.emit('connect');
  p.queue(rutube);
  responses.shift()([youtube]);
  await new Promise(setImmediate);
  assert.match(p.frame.src, /rutube/);
});

test('a hidden OBS source must not start a track before its parent grants playback', () => {
  const p = player({ embedded: true });
  p.queue(youtube);
  assert.ok(!p.frame.src);
  p.allow(true);
  assert.match(p.frame.src, /youtube/);
  p.allow(false);
  p.tick(2500);
  assert.ok(!p.frame.src);
  p.allow(true);
  assert.match(p.frame.src, /youtube/);
});

test('YouTube retries play even after unmute succeeds, then stops once playing', () => {
  const p = player();
  const started = [];
  p.socket.on('music:started', data => started.push(data.id));
  p.queue(youtube);
  p.frame.onload();
  p.message({ event: 'onReady' });
  p.message({ event: 'infoDelivery', info: { muted: false, volume: 50, playerState: -1 } });
  p.commands.length = 0;
  p.tick(3000);
  assert.ok(p.commands.some(c => c.func === 'playVideo'));
  assert.deepEqual(started, []);
  p.message({ event: 'onStateChange', info: 1 });
  p.message({ event: 'infoDelivery', info: { currentTime: 2, duration: 60, playerState: 1 } });
  assert.deepEqual(started, ['yt']);
  p.commands.length = 0;
  p.tick(3000);
  assert.ok(!p.commands.some(c => c.func === 'playVideo'));
});

test('VK and Rutube start with no SDK and cancel retries on removal', () => {
  for (const item of [vk, rutube]) {
    const p = player();
    p.queue(item);
    p.frame.onload();
    p.tick(3000);
    assert.ok(p.commands.some(c => c.method === 'play' || c.type === 'player:play'));
    p.commands.length = 0;
    p.queue();
    p.tick(60000);
    assert.deepEqual(p.commands, []);
  }
});

test('inactive OBS source stays silent when only its visibility changes', () => {
  const p = player();
  p.events.emit('obsSourceActiveChanged', { detail: { active: false } });
  p.events.emit('obsSourceVisibleChanged', { detail: { visible: true } });
  p.queue(youtube);
  assert.ok(!p.frame.src);
  p.events.emit('obsSourceActiveChanged', { detail: { active: true } });
  assert.match(p.frame.src, /youtube/);
});

test('unavailable embed and silent player advance the queue without marking either played', () => {
  const p = player();
  const failed = [], played = [];
  p.socket.on('music:failed', data => failed.push([data.id, data.reason]));
  p.socket.on('music:played', data => played.push(data.id));
  p.queue(youtube, vk, rutube);
  p.message({ event: 'onError', info: 150 });
  p.tick(150);
  assert.match(p.frame.src, /vk\.com/);
  p.tick(45000);
  p.tick(150);
  assert.match(p.frame.src, /rutube/);
  p.message({ type: 'player:playStart' });
  p.tick(45000);
  assert.deepEqual(failed, [['yt', 'embed'], ['vk', 'timeout']]);
  assert.deepEqual(played, []);
});

test('a second widget cannot reject a track already playing in OBS', () => {
  const p = player();
  const failed = [];
  p.socket.on('music:failed', data => failed.push(data.id));
  p.queue({ ...youtube, status: 'playing' });
  p.message({ event: 'onError', info: 101 });
  p.tick(45000);
  assert.deepEqual(failed, []);
});
