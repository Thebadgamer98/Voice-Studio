'use strict';
/*
 * Browser stand-in for the Android bridge, used only by the single-file VoiceStudio.html
 * (packed by tools/make_html.py; never part of the APK). It offers just what a browser can do:
 * a Library kept in this browser (IndexedDB), saved scripts (localStorage), downloads,
 * dropped script files, and keeping the screen awake. Everything else is left undefined, so the
 * app's own "Android only" guards apply.
 */
window.VS_DESKTOP = true;
(function () {
  const eps = new Map();                 // id -> { meta, blob }
  const parts = new Map();               // id -> byte chunks of an episode being saved
  const urls = new Map();
  const writes = new Map();              // id -> promise of the pending database write
  let dropped = [], lock = null, wantAwake = false;

  const db = new Promise((res, rej) => {
    try {
      const r = indexedDB.open('voicestudio', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('eps', { keyPath: 'id' });
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    } catch (e) { rej(e); }
  });
  function tx(mode, fn) {
    return db.then(d => new Promise((res, rej) => {
      const t = d.transaction('eps', mode), out = fn(t.objectStore('eps'));
      t.oncomplete = () => res(out && out.result); t.onerror = t.onabort = () => rej(t.error || new Error('storage failed'));
    }));
  }
  const persist = id => {
    const e = eps.get(id); if (!e) return Promise.resolve();
    const p = tx('readwrite', s => s.put({ id, meta: e.meta, blob: e.blob }));
    writes.set(id, p); p.catch(() => { });
    return p;
  };
  tx('readonly', s => s.getAll()).then(all => {
    (all || []).forEach(x => { if (!eps.has(x.id)) eps.set(x.id, { meta: x.meta, blob: x.blob }); });
    if (window.vsLibReady) window.vsLibReady();
  }).catch(() => { });

  const scripts = () => { try { return JSON.parse(localStorage.getItem('vs_scripts') || '{}'); } catch (e) { return {}; } };
  const keepScripts = o => { try { localStorage.setItem('vs_scripts', JSON.stringify(o)); return 'OK'; } catch (e) { return 'ERR:This browser is out of storage space.'; } };
  const download = (blob, name) => {
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  };
  const b64 = s => { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; };
  async function wake() {
    try {
      if (wantAwake && !lock && navigator.wakeLock && !document.hidden) { lock = await navigator.wakeLock.request('screen'); lock.addEventListener('release', () => { lock = null; }); }
      else if (!wantAwake && lock) { const l = lock; lock = null; await l.release(); }
    } catch (e) { }
  }
  document.addEventListener('visibilitychange', wake);

  window.Android = {
    appVersion() { return JSON.stringify(window.VS_VERSION || { name: '0', code: 0 }); },
    keepAwake(on) { wantAwake = !!on; wake(); },

    libList() { return JSON.stringify([...eps.values()].map(e => e.meta)); },
    libBegin(id) { parts.set(id, []); return 'OK'; },
    libAppend(id, chunk) { if (!parts.has(id)) return 'ERR:not started'; parts.get(id).push(b64(chunk)); return 'OK'; },
    libEnd(id, json) {
      const meta = JSON.parse(json), blob = new Blob(parts.get(id) || [], { type: meta.fmt === 'wav' ? 'audio/wav' : 'audio/mpeg' });
      parts.delete(id); meta.size = blob.size; eps.set(id, { meta, blob }); persist(id); return 'OK';
    },
    async libFlush(id) {
      try { await writes.get(id); if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); }
      catch (e) { throw new Error('This browser would not store the episode (' + (e && e.message || e) + '). Use the Save button to keep a copy.'); }
    },
    libDelete(id) {
      eps.delete(id); if (urls.has(id)) { URL.revokeObjectURL(urls.get(id)); urls.delete(id); }
      tx('readwrite', s => s.delete(id)).catch(() => { }); return 'OK';
    },
    audioUrl(id) { const e = eps.get(id); if (!e) return ''; if (!urls.has(id)) urls.set(id, URL.createObjectURL(e.blob)); return urls.get(id); },
    libExport(id, name) { const e = eps.get(id); if (!e) return 'ERR:Episode not found.'; download(e.blob, name); return 'OK:' + name; },
    capGet(id) { const e = eps.get(id); return e && e.meta.caps ? JSON.stringify(e.meta.caps) : ''; },
    capSave(id, json) { const e = eps.get(id); if (!e) return 'ERR:Episode not found.'; e.meta.caps = JSON.parse(json); persist(id); return 'OK'; },

    scriptList() { return JSON.stringify(Object.entries(scripts()).map(([file, v]) => ({ file, size: v.t.length, mtime: v.m, where: 'phone' }))); },
    scriptSave(name, text) { const o = scripts(); o[name + (/^\s*[\[{]/.test(text) ? '.json' : '.txt')] = { t: text, m: Date.now() }; return keepScripts(o); },
    scriptRead(file) { const v = scripts()[file]; return v ? 'OK:' + v.t : 'ERR:That script is gone.'; },
    scriptDelete(file) { const o = scripts(); delete o[file]; return keepScripts(o); },

    libRename(id, title, show) { const e = eps.get(id); if (!e) return 'ERR:Episode not found.'; e.meta.origTitle = e.meta.origTitle || e.meta.title; e.meta.title = title; e.meta.show = show; persist(id); return 'OK'; },
    notifyReady(title, text) {
      try { if (document.hidden && window.Notification && Notification.permission === 'granted') new Notification(title, { body: text }); } catch (e) { }
    },
    buildState(count) { try { if (count > 0 && window.Notification && Notification.permission === 'default') Notification.requestPermission(); } catch (e) { } },

    takeShared() { const x = JSON.stringify(dropped); dropped = []; return x; }
  };

  // drag script files (or selected text) anywhere onto the page
  window.addEventListener('dragover', e => e.preventDefault());
  window.addEventListener('drop', async e => {
    if (e.target && /^(TEXTAREA|INPUT)$/.test(e.target.tagName)) return;
    e.preventDefault();
    const dt = e.dataTransfer; if (!dt) return;
    const files = [...(dt.files || [])], text = dt.getData('text');
    for (const f of files) { try { dropped.push({ name: f.name, text: await f.text() }); } catch (x) { } }
    if (!files.length && text) dropped.push({ name: 'Dropped text', text });
    if (dropped.length && window.vsShared) window.vsShared();
  });

  // wording and controls that only make sense on the phone
  document.addEventListener('DOMContentLoaded', () => {
    const hide = el => { if (el) el.style.display = 'none'; };
    document.querySelectorAll('button[data-fmt=m4a]').forEach(hide);
    hide(document.getElementById('abtest') && document.getElementById('abtest').closest('.row'));
    hide(document.getElementById('pickSave').closest('.card'));
    document.getElementById('keymsg').textContent = 'Saved in this browser only. You paste it once.';
    document.querySelector('#pg-lib .sub').textContent = 'Episodes you have built here. They stay in this browser: use Save for a permanent copy.';
    document.querySelector('#sharecard h2').textContent = 'Dropped on Voice Studio';
  });
  window.addEventListener('beforeunload', e => {
    try { if (typeof jobsPending === 'function' && jobsPending() > 0) { e.preventDefault(); e.returnValue = ''; } } catch (x) { }
  });
})();
