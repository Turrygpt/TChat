(() => {
  function mount(socket, layer) {
    let config, signature, timer, bag = [], active = null;
    function schedule(fn, ms) { clearTimeout(timer); timer = setTimeout(fn, ms); }
    function clear() {
      clearTimeout(timer);
      active = null;
      layer.classList.remove('visible');
      const video = layer.querySelector('video');
      if (video) { video.pause(); video.removeAttribute('src'); video.load(); }
      layer.replaceChildren();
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
      const id = bag.shift();
      const banner = config.library.find(b => b.id === id);
      play(banner);
    }
    function play(banner) {
      const media = document.createElement(banner.video ? 'video' : 'img');
      active = media;
      function finish(failed) {
        if (active !== media) return;
        clear();
        schedule(next, Math.max(failed ? 1000 : 0, config.interval * 1000));
      }
      function reveal() {
        if (active !== media) return;
        layer.classList.add('visible');
        if (banner.video) media.play().catch(() => finish(true));
        schedule(() => {
          layer.classList.remove('visible');
          schedule(() => finish(false), 320);
        }, config.duration * 1000 - 320);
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
      layer.dataset.side = state.side;
      if (state.enabled && state.queue.length) next();
    });
  }
  window.TChatAdvertising = { mount };
})();
