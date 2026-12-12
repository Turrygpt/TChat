(() => {
  const el = id => document.getElementById(id);
  const api = window.tchat;
  let library = [];
  let queue = [];
  let loaded = false;
  let assetBase;
  const status = text => { el('adStatus').textContent = text; };
  function renderLibrary(items) {
    library = items;
    el('adLibrary').replaceChildren(...items.map(b => new Option(b.name, b.id)));
  }
  function preview() {
    const target = el('adPreview');
    target.replaceChildren();
    const b = library.find(b => b.id === el('adLibrary').value);
    if (!b || !assetBase || !el('adsSection').classList.contains('is-active')) return;
    const media = document.createElement(b.video ? 'video' : 'img');
    media.style.cssText = 'height:108px;max-width:100%;object-fit:contain';
    if (b.video) { media.muted = true; media.autoplay = true; media.loop = true; }
    media.src = new URL(b.url, assetBase).href;
    target.append(media);
  }
  function renderQueue() {
    const list = el('adQueue');
    list.replaceChildren();
    el('adEmpty').hidden = queue.length !== 0;
    queue.forEach((id, index) => {
      const item = document.createElement('li');
      item.style.marginBottom = '10px';
      const name = library.find(b => b.id === id).name;
      const label = document.createElement('strong');
      label.textContent = name;
      const actions = document.createElement('div');
      actions.className = 'actions';
      function action(text, disabled, fn) {
        const btn = document.createElement('button');
        btn.className = 'button button--ghost';
        btn.textContent = text;
        btn.disabled = disabled;
        btn.setAttribute('aria-label', text + ' · ' + name);
        btn.onclick = () => { fn(); renderQueue(); status('Есть несохранённые изменения'); };
        actions.append(btn);
      }
      function move(by) { queue.splice(index + by, 0, queue.splice(index, 1)[0]); }
      action('↑', index === 0, () => move(-1));
      action('↓', index === queue.length - 1, () => move(1));
      action('Убрать', false, () => queue.splice(index, 1));
      item.append(label, actions);
      list.append(item);
    });
  }
  async function load() {
    if (loaded) { preview(); return; }
    try {
      const s = await api.getAds();
      renderLibrary(s.library);
      queue = s.queue;
      renderQueue();
      el('adEnabled').checked = s.enabled;
      for (const [id, key] of [['adSide','side'],['adMode','mode'],['adDuration','duration'],['adInterval','interval']]) el(id).value = s[key];
      el('adControls').disabled = el('adAdd').disabled = el('adSave').disabled = false;
      el('adTest').disabled = !api.testAd;
      if (api.pickAd) el('adUpload').disabled = false;
      else el('adFormats').textContent = 'Для загрузки нового файла откройте этот раздел в приложении TChat для Windows.';
      loaded = true;
      assetBase = location.protocol === 'file:' ? (await api.getServerStatus()).url : location.origin;
      preview();
    } catch (e) { status(e.message); }
  }
  document.querySelector('[data-tab="ads"]').addEventListener('click', load);
  document.querySelectorAll('.tab:not([data-tab="ads"])').forEach(tab => tab.addEventListener('click', () => el('adPreview').replaceChildren()));
  el('adLibrary').onchange = preview;
  el('adControls').oninput = () => status('Есть несохранённые изменения');
  el('adAdd').onclick = () => {
    queue.push(el('adLibrary').value);
    renderQueue();
    status('Есть несохранённые изменения');
  };
  el('adTest').onclick = async () => {
    if (!el('adDuration').reportValidity()) return;
    const button = el('adTest');
    const result = el('adTestStatus');
    button.disabled = true;
    result.hidden = true;
    try {
      const sent = await api.testAd({
        id: el('adLibrary').value,
        side: el('adSide').value,
        duration: el('adDuration').valueAsNumber,
      });
      result.textContent = sent ? 'Тест отправлен в общий оверлей OBS.' : 'Подключите общий оверлей в OBS и повторите тест.';
    } catch (e) { result.textContent = e.message; }
    finally {
      result.hidden = false;
      button.disabled = false;
    }
  };
  el('adUpload').onclick = async () => {
    el('adUpload').disabled = true;
    try {
      const s = await api.pickAd();
      if (!s) return;
      renderLibrary(s.library);
      el('adLibrary').value = s.library[s.library.length - 1].id;
      preview();
      status('Баннер загружен. Нажмите «В очередь», чтобы добавить показ.');
    } catch (e) { status(e.message); }
    finally { el('adUpload').disabled = false; }
  };
  el('adSave').onclick = async () => {
    if (!el('adDuration').reportValidity() || !el('adInterval').reportValidity()) return;
    el('adSave').disabled = true;
    try {
      await api.saveAds({ enabled: el('adEnabled').checked, side: el('adSide').value, mode: el('adMode').value,
        interval: el('adInterval').valueAsNumber, duration: el('adDuration').valueAsNumber, queue: [...queue] });
      status('Настройки и очередь сохранены');
    } catch (e) { status(e.message); }
    finally { el('adSave').disabled = false; }
  };
})();
