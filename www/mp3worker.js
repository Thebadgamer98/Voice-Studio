// Encodes 24 kHz mono 16-bit PCM to MP3 off the main thread, using the bundled lamejs.
importScripts('lame.min.js');
let enc = null, out = [], total = 0, done = 0;
onmessage = function (e) {
  const m = e.data;
  try {
    if (m.cmd === 'init') {
      enc = new lamejs.Mp3Encoder(1, m.rate || 24000, m.kbps || 96);
      out = []; total = m.total || 0; done = 0;
    } else if (m.cmd === 'pcm') {
      const pcm = new Int16Array(m.buf);
      const N = 1152 * 10;
      for (let i = 0; i < pcm.length; i += N) {
        const d = enc.encodeBuffer(pcm.subarray(i, i + N));
        if (d.length) out.push(new Uint8Array(d));
      }
      done += pcm.length;
      postMessage({ type: 'progress', done: done, total: total });
    } else if (m.cmd === 'finish') {
      const f = enc.flush();
      if (f.length) out.push(new Uint8Array(f));
      postMessage({ type: 'done', parts: out });
      out = []; enc = null;
    }
  } catch (err) {
    postMessage({ type: 'error', message: String((err && err.message) || err) });
  }
};
