(() => {
  function mount(socket, layer) {
    let config, signature, timer, bag = [], active = null, automaticId = null;
    function schedule(fn, ms) { clearTimeout(timer); timer = setTimeout(fn, ms); }
    function clear() {
      clearTimeout(timer);
      active = null;
      automaticId = null;
      layer.classList.remove('visible');
      const video = layer.querySelector('video');
      if (video) { video.pause(); video.removeAttribute('src'); video.load(); }
      layer.replaceChildren();
    }
    function resume(failed) {
      if (config?.enabled && config.queue.length) {
        schedule(next, Math.max(failed ? 1000 : 0, config.interval * 1000));
      }
    }
    function next() {
      if (!bag.length) {
        bag = [...config.queue];
        if (config.mode === 'random') {
          for (let i = bag.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [bag[i], bag[j]] = [bag[j], bag[i]];
          }
        }
      }
      automaticId = bag.shift();
      const banner = config.library.find(b => b.id === automaticId);
      play(banner, config);
    }
    function play(banner, { side, duration }) {
      const media = document.createElement(banner.video ? 'video' : 'img');
      active = media;
      layer.dataset.side = side;
      function finish(failed) {
        if (active !== media) return;
        clear();
        resume(failed);
      }
      function reveal() {
        if (active !== media) return;
        layer.classList.add('visible');
        if (banner.video) media.play().catch(() => finish(true));
        schedule(() => {
          layer.classList.remove('visible');
          schedule(() => finish(false), 320);
        }, duration * 1000 - 320);
      }
      media.addEventListener(banner.video ? 'loadeddata' : 'load', reveal, { once: true });
      media.addEventListener('error', () => finish(true), { once: true });
      if (banner.video) { media.muted = true; media.loop = true; media.playsInline = true; }
      layer.append(media);
      void layer.offsetWidth;
      schedule(() => finish(true), 10000);
      media.src = banner.url;
    }
    socket.on('ads:settings', state => {
      const nextSignature = JSON.stringify(state);
      if (signature === nextSignature) return;
      signature = nextSignature;
      clear();
      config = state;
      bag = [];
      if (state.enabled && state.queue.length) next();
    });
    socket.on('ads:test', ({ banner, side, duration }) => {
      if (automaticId !== null) bag.unshift(automaticId);
      clear();
      play(banner, { side, duration });
    });
    socket.on('connect', () => socket.emit('ads:subscribe'));
    if (socket.connected) socket.emit('ads:subscribe');
  }
  window.TChatAdvertising = { mount };
})();
