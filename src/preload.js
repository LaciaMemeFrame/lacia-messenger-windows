'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('laciaDesktop', {
  isDesktop: true,
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome
  },
  reload: () => ipcRenderer.send('desktop:reload'),
  openExternal: (url) => ipcRenderer.send('desktop:open-external', url),
  getLocation: () => ipcRenderer.invoke('desktop:get-location'),
  notify: (title, body, opts) => ipcRenderer.send('desktop:notify', {
    title: title,
    body: body,
    chatId: (opts && opts.chatId) || null,
    chatType: (opts && opts.chatType) || null,
    tag: (opts && opts.tag) || ''
  }),
  onNotificationClick: (cb) => {
    if (typeof cb !== 'function') return;
    ipcRenderer.on('desktop:notification-click', (ev, data) => { try { cb(data || {}); } catch (e) {} });
  }
});

// ===================== Выбор источника для демонстрации экрана =====================
let pickerHost = null;
let pickerKeyHandler = null;

function closePicker() {
  if (pickerHost) {
    try { pickerHost.remove(); } catch (e) {}
    pickerHost = null;
  }
  if (pickerKeyHandler) {
    document.removeEventListener('keydown', pickerKeyHandler, true);
    pickerKeyHandler = null;
  }
}

function pickSource(sourceId) {
  try { ipcRenderer.send('desktop:source-picked', sourceId || null); } catch (e) {}
  closePicker();
}

function el(tag, styles, attrs) {
  const node = document.createElement(tag);
  if (styles) Object.assign(node.style, styles);
  if (attrs) {
    for (const k of Object.keys(attrs)) {
      if (k === 'text') node.textContent = attrs[k];
      else if (k === 'html') node.innerHTML = attrs[k];
      else node.setAttribute(k, attrs[k]);
    }
  }
  return node;
}

function showPicker(payload) {
  closePicker();
  const sources = (payload && payload.sources) || [];
  if (!sources.length) { pickSource(null); return; }

  const host = el('div', {
    position: 'fixed', inset: '0', zIndex: '2147483600',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    background: 'rgba(4, 8, 16, 0.74)', backdropFilter: 'blur(14px)', webkitBackdropFilter: 'blur(14px)',
    fontFamily: '"Segoe UI", system-ui, -apple-system, sans-serif', color: '#eaf2ff',
    padding: '24px', boxSizing: 'border-box'
  });
  host.id = 'lacia-source-picker';

  const style = document.createElement('style');
  style.textContent = `
    #lacia-source-picker * { box-sizing: border-box; }
    #lacia-source-picker .lsp-panel {
      width: min(900px, 94vw); max-height: 88vh; display: flex; flex-direction: column;
      border-radius: 24px; overflow: hidden;
      background: linear-gradient(180deg, #15243f 0%, #0e192c 46%, #0c1526 100%);
      border: 1px solid rgba(148, 180, 255, 0.2);
      box-shadow: 0 34px 90px rgba(0, 0, 0, 0.65), inset 0 1px 0 rgba(255, 255, 255, 0.07);
      animation: lspIn .2s ease;
    }
    @keyframes lspIn { from { opacity: 0; transform: translateY(8px) scale(.985); } to { opacity: 1; transform: none; } }
    #lacia-source-picker .lsp-head {
      display: flex; align-items: center; gap: 12px; padding: 18px 20px 12px;
    }
    #lacia-source-picker .lsp-ico {
      width: 38px; height: 38px; border-radius: 12px; flex-shrink: 0; display: grid; place-items: center;
      background: linear-gradient(135deg, #0ea5e9, #6366f1); color: #fff;
      box-shadow: 0 8px 18px rgba(56, 130, 246, 0.4), inset 0 1px 0 rgba(255, 255, 255, 0.3);
    }
    #lacia-source-picker .lsp-ico svg { width: 20px; height: 20px; display: block; }
    #lacia-source-picker .lsp-title { font-size: 17px; font-weight: 750; color: #f6f9ff; letter-spacing: -0.01em; }
    #lacia-source-picker .lsp-sub { font-size: 12.5px; color: #93a8c8; margin-top: 2px; }
    #lacia-source-picker .lsp-close {
      margin-left: auto; width: 34px; height: 34px; border-radius: 50%; border: 1px solid rgba(148, 180, 255, 0.2);
      background: rgba(148, 180, 255, 0.08); color: #cfe0ff; cursor: pointer; display: grid; place-items: center;
      font-size: 16px; line-height: 1; padding: 0; transition: all .18s ease;
    }
    #lacia-source-picker .lsp-close:hover { background: rgba(244, 63, 94, 0.22); border-color: rgba(251, 113, 133, 0.45); color: #fff; }
    #lacia-source-picker .lsp-grid {
      display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 12px;
      padding: 8px 20px 18px; overflow-y: auto; align-content: start;
    }
    #lacia-source-picker .lsp-card {
      position: relative; display: flex; flex-direction: column; gap: 8px; padding: 8px; border-radius: 16px;
      background: rgba(20, 34, 58, 0.85); border: 1px solid rgba(148, 180, 255, 0.14); cursor: pointer;
      transition: transform .16s ease, border-color .16s ease, box-shadow .16s ease, background .16s ease;
      text-align: left; color: inherit; font-family: inherit;
    }
    #lacia-source-picker .lsp-card:hover {
      transform: translateY(-2px); border-color: rgba(124, 150, 255, 0.55);
      background: rgba(30, 50, 86, 0.92); box-shadow: 0 12px 26px rgba(0, 0, 0, 0.3);
    }
    #lacia-source-picker .lsp-thumb {
      width: 100%; aspect-ratio: 16 / 10; border-radius: 10px; overflow: hidden; background: #060b15;
      display: grid; place-items: center; border: 1px solid rgba(255, 255, 255, 0.06);
    }
    #lacia-source-picker .lsp-thumb img { width: 100%; height: 100%; object-fit: contain; display: block; }
    #lacia-source-picker .lsp-meta { display: flex; align-items: center; gap: 8px; min-width: 0; padding: 0 2px 2px; }
    #lacia-source-picker .lsp-appicon { width: 18px; height: 18px; border-radius: 5px; flex-shrink: 0; object-fit: contain; }
    #lacia-source-picker .lsp-name {
      font-size: 12.5px; font-weight: 650; color: #eef5ff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 1; min-width: 0;
    }
    #lacia-source-picker .lsp-kind {
      flex-shrink: 0; font-size: 10px; font-weight: 800; letter-spacing: 0.05em; text-transform: uppercase;
      padding: 3px 7px; border-radius: 7px; background: rgba(148, 180, 255, 0.12); border: 1px solid rgba(148, 180, 255, 0.16); color: #b9cdf0;
    }
    #lacia-source-picker .lsp-card[data-kind="screen"] .lsp-kind { background: rgba(34, 211, 238, 0.16); border-color: rgba(103, 232, 249, 0.3); color: #cffafe; }
    #lacia-source-picker .lsp-foot {
      display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 20px 16px;
      border-top: 1px solid rgba(148, 180, 255, 0.1); font-size: 12px; color: #8ea3c2;
    }
    #lacia-source-picker .lsp-cancel {
      padding: 9px 18px; border-radius: 12px; border: 1px solid rgba(148, 180, 255, 0.2);
      background: rgba(148, 180, 255, 0.08); color: #dbe8ff; font-weight: 650; font-size: 13px; cursor: pointer;
      font-family: inherit; transition: all .16s ease;
    }
    #lacia-source-picker .lsp-cancel:hover { background: rgba(148, 180, 255, 0.16); color: #fff; }
    @media (max-width: 640px) {
      #lacia-source-picker { padding: 10px; }
      #lacia-source-picker .lsp-grid { grid-template-columns: 1fr 1fr; padding: 8px 12px 14px; gap: 8px; }
      #lacia-source-picker .lsp-head { padding: 14px 14px 8px; }
      #lacia-source-picker .lsp-foot { padding: 10px 14px 12px; }
    }
  `;
  host.appendChild(style);

  const panel = el('div', {}, { class: 'lsp-panel' });
  const head = el('div', {}, { class: 'lsp-head' });
  head.appendChild(el('div', {}, {
    class: 'lsp-ico',
    html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/><path d="M12 8v5M9.5 10.5 12 8l2.5 2.5"/></svg>'
  }));
  const titles = el('div');
  titles.appendChild(el('div', {}, { class: 'lsp-title', text: 'Демонстрация экрана' }));
  titles.appendChild(el('div', {}, { class: 'lsp-sub', text: 'Выберите экран или окно — например, окно OBS с вашей сценой' }));
  head.appendChild(titles);
  const closeBtn = el('button', {}, { class: 'lsp-close', type: 'button', title: 'Отмена', 'aria-label': 'Отмена', text: '✕' });
  closeBtn.addEventListener('click', () => pickSource(null));
  head.appendChild(closeBtn);
  panel.appendChild(head);

  const grid = el('div', {}, { class: 'lsp-grid' });
  // Сначала экраны, затем окна
  const sorted = sources.slice().sort((a, b) => {
    const ka = /^screen:/.test(a.id) ? 0 : 1, kb = /^screen:/.test(b.id) ? 0 : 1;
    return ka - kb;
  });
  for (const s of sorted) {
    const isScreen = /^screen:/.test(s.id);
    const card = el('button', {}, { class: 'lsp-card', type: 'button', 'data-kind': isScreen ? 'screen' : 'window', title: s.name });
    const thumb = el('div', {}, { class: 'lsp-thumb' });
    if (s.thumbnail) {
      const img = el('img', {}, { src: s.thumbnail, alt: '', draggable: 'false' });
      thumb.appendChild(img);
    } else {
      thumb.appendChild(el('span', { fontSize: '11.5px', color: '#7f93b3', textAlign: 'center', padding: '0 8px' }, { text: 'Нет превью' }));
    }
    card.appendChild(thumb);
    const meta = el('div', {}, { class: 'lsp-meta' });
    if (s.appIcon) meta.appendChild(el('img', {}, { class: 'lsp-appicon', src: s.appIcon, alt: '' }));
    meta.appendChild(el('span', {}, { class: 'lsp-name', text: s.name }));
    meta.appendChild(el('span', {}, { class: 'lsp-kind', text: isScreen ? 'Экран' : 'Окно' }));
    card.appendChild(meta);
    card.addEventListener('click', () => pickSource(s.id));
    grid.appendChild(card);
  }
  panel.appendChild(grid);

  const foot = el('div', {}, { class: 'lsp-foot' });
  foot.appendChild(el('span', {}, { text: 'OBS: выберите его окно или запустите полноэкранную проекцию сцены. Звук не передаётся. Esc — отмена.' }));
  const cancelBtn = el('button', {}, { class: 'lsp-cancel', type: 'button', text: 'Отмена' });
  cancelBtn.addEventListener('click', () => pickSource(null));
  foot.appendChild(cancelBtn);
  panel.appendChild(foot);

  host.appendChild(panel);
  document.documentElement.appendChild(host);
  pickerHost = host;

  pickerKeyHandler = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      pickSource(null);
    }
  };
  document.addEventListener('keydown', pickerKeyHandler, true);
}

ipcRenderer.on('desktop:pick-source', (ev, payload) => { try { showPicker(payload); } catch (e) { ipcRenderer.send('desktop:source-picked', null); } });
ipcRenderer.on('desktop:pick-cancel', () => closePicker());
