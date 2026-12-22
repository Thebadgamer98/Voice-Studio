package com.thebadgamer.voicestudio;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentValues;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.content.Intent;
import android.app.PendingIntent;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaFormat;
import android.media.MediaMuxer;
import android.util.Base64;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.concurrent.ConcurrentHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * Voice Studio: a WebView shell around the web app in assets/www.
 * The page is served from a fake https origin so storage, workers and fetch behave normally.
 * Built episodes live in filesDir/podcasts and are streamed to the page with HTTP Range support.
 */
public class MainActivity extends Activity {
    private static final String HOST = "appassets.androidplatform.net";
    private static final int REQ_FILE = 41, REQ_STORAGE = 42, REQ_TREE = 43, REQ_NOTIF = 44;
    private static final Pattern ID = Pattern.compile("[A-Za-z0-9_-]{1,64}");

    private WebView web;
    private ValueCallback<Uri[]> chooser;
    private File podcasts;
    private final Map<String, OutputStream> open = new HashMap<String, OutputStream>();
    private final Map<String, File> openFiles = new HashMap<String, File>();
    private final Map<String, String[]> exportInfo = new HashMap<String, String[]>();
    private SharedPreferences prefs;
    private String pendingKind = "save";
    static volatile String pickState = "idle";
    static volatile String opState = "idle", opMsg = "", scanState = "idle", scanMsg = "";
    static volatile long opDone = 0, opTotal = 0;
    static volatile String scanJson = "[]";
    private static class Ref { Uri tree; String audioDoc, metaDoc, ext; long size; }
    private static class SRef { Uri tree; String doc; long size; }
    private final Map<String, SRef> sRefs = new ConcurrentHashMap<String, SRef>();
    private File scriptsDir;

    private static String cleanName(String s, String fallback) {
        if (s == null) s = "";
        s = s.replaceAll("[^\\p{L}\\p{N} ,.'()_-]", "").replaceAll("\\s+", " ").trim();
        if (s.length() > 90) s = s.substring(0, 90).trim();
        return s.length() == 0 ? fallback : s;
    }

    /** Find a child directory called name under the tree root, creating it if missing. */
    private Uri childDir(Uri tree, String name, boolean create) throws Exception {
        String rootId = DocumentsContract.getTreeDocumentId(tree);
        Uri kids = DocumentsContract.buildChildDocumentsUriUsingTree(tree, rootId);
        Cursor c = getContentResolver().query(kids, new String[]{DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_MIME_TYPE}, null, null, null);
        if (c != null) {
            try {
                while (c.moveToNext())
                    if (name.equals(c.getString(1)) && DocumentsContract.Document.MIME_TYPE_DIR.equals(c.getString(2)))
                        return docUri(tree, c.getString(0));
            } finally { c.close(); }
        }
        if (!create) return null;
        return DocumentsContract.createDocument(getContentResolver(), docUri(tree, rootId), DocumentsContract.Document.MIME_TYPE_DIR, name);
    }

    private boolean nameTaken(Uri parentDoc, Uri tree, String name) {
        try {
            Uri kids = DocumentsContract.buildChildDocumentsUriUsingTree(tree, DocumentsContract.getDocumentId(parentDoc));
            Cursor c = getContentResolver().query(kids, new String[]{DocumentsContract.Document.COLUMN_DISPLAY_NAME}, null, null, null);
            if (c == null) return false;
            try { while (c.moveToNext()) if (name.equalsIgnoreCase(c.getString(0))) return true; } finally { c.close(); }
        } catch (Exception e) { }
        return false;
    }
    private final Map<String, Ref> refs = new ConcurrentHashMap<String, Ref>();

    /** Caption data (start/end/speaker/text per sentence) lives inside an episode's info JSON; keep it out of the Library list. */
    private final Map<String, String> capCache = new ConcurrentHashMap<String, String>();

    private void stripCaps(JSONObject o, String id) {
        try {
            JSONObject c = o.optJSONObject("caps");
            if (c != null) { capCache.put(id, c.toString()); o.remove("caps"); o.put("hasCaps", true); }
            else if (capCache.containsKey(id) || new File(podcasts, id + ".caps.json").isFile()) o.put("hasCaps", true);
        } catch (Exception e) { }
    }

    private void askNotificationPermission() {
        if (Build.VERSION.SDK_INT < 33 || prefs.getBoolean("asked_notif", false)) return;
        final String p = "android.permission.POST_NOTIFICATIONS";
        runOnUiThread(new Runnable() {
            public void run() {
                try {
                    if (checkSelfPermission(p) != PackageManager.PERMISSION_GRANTED) {
                        prefs.edit().putBoolean("asked_notif", true).apply();
                        requestPermissions(new String[]{p}, REQ_NOTIF);
                    }
                } catch (Exception e) { }
            }
        });
    }

    private volatile boolean visible = false;
    @Override protected void onStart() { super.onStart(); visible = true; }
    @Override protected void onStop() { visible = false; super.onStop(); }
    @Override protected void onDestroy() {          // the page goes with the activity, so builds cannot continue
        if (BuildService.running) stopService(new Intent(this, BuildService.class));
        BuildService.running = false;
        super.onDestroy();
    }

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        podcasts = new File(getFilesDir(), "podcasts");
        scriptsDir = new File(getFilesDir(), "scripts");
        scriptsDir.mkdirs();
        podcasts.mkdirs();
        prefs = getSharedPreferences("vs", 0);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#0e1014"));
        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#0e1014"));
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
        setContentView(root);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        web.addJavascriptInterface(new Bridge(), "Android");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                if (u == null || !HOST.equals(u.getHost())) return null;
                try {
                    return serve(u.getPath(), r.getRequestHeaders());
                } catch (Exception e) {
                    return plain(500, "Server Error", "text/plain", "error: " + e);
                }
            }
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, String url) {
                Uri u = Uri.parse(url);
                if (HOST.equals(u.getHost())) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception e) { }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (chooser != null) chooser.onReceiveValue(null);
                chooser = cb;
                Intent i = new Intent(Intent.ACTION_GET_CONTENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType("*/*");
                try {
                    startActivityForResult(Intent.createChooser(i, "Choose a script"), REQ_FILE);
                } catch (Exception e) {
                    chooser = null;
                    return false;
                }
                return true;
            }
        });
        if (Build.VERSION.SDK_INT >= 26) {   // do not let Android demote the page's process while it is off screen
            try { WebView.class.getMethod("setRendererPriorityPolicy", int.class, boolean.class).invoke(web, 2, false); } catch (Throwable e) { }
        }
        if (b == null) web.loadUrl("https://" + HOST + "/index.html");
        else web.restoreState(b);
        if (b == null) handleShare(getIntent());
    }

    // ---- scripts shared to the app (Share sheet, or "Open with") ----
    private final ArrayList<String[]> shared = new ArrayList<String[]>();

    @Override
    protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        setIntent(i);
        handleShare(i);
    }

    private String uriName(Uri u) {
        String n = null;
        try {
            Cursor c = getContentResolver().query(u, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null);
            if (c != null) { try { if (c.moveToFirst()) n = c.getString(0); } finally { c.close(); } }
        } catch (Throwable e) { }
        if (n == null || n.length() == 0) { n = u.getLastPathSegment(); if (n == null) n = "Shared script"; }
        return n;
    }

    private String readUri(Uri u) throws IOException {
        InputStream in = getContentResolver().openInputStream(u);
        if (in == null) throw new IOException("cannot open");
        try {
            java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[65536]; int n, tot = 0;
            while ((n = in.read(buf)) > 0) { bo.write(buf, 0, n); tot += n; if (tot > 8 * 1024 * 1024) break; }
            return new String(bo.toByteArray(), "UTF-8");
        } finally { try { in.close(); } catch (Exception e) { } }
    }

    private void handleShare(Intent i) {
        if (i == null) return;
        String a = i.getAction();
        if (!Intent.ACTION_SEND.equals(a) && !Intent.ACTION_SEND_MULTIPLE.equals(a) && !Intent.ACTION_VIEW.equals(a)) return;
        ArrayList<Uri> uris = new ArrayList<Uri>();
        try {
            if (Intent.ACTION_VIEW.equals(a)) { if (i.getData() != null) uris.add(i.getData()); }
            else if (Intent.ACTION_SEND_MULTIPLE.equals(a)) {
                ArrayList<Uri> l = i.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if (l != null) uris.addAll(l);
            } else {
                Uri u = (Uri) i.getParcelableExtra(Intent.EXTRA_STREAM);
                if (u != null) uris.add(u);
            }
            if (uris.isEmpty() && i.getClipData() != null) {
                ClipData cd = i.getClipData();
                for (int k = 0; k < cd.getItemCount(); k++) if (cd.getItemAt(k).getUri() != null) uris.add(cd.getItemAt(k).getUri());
            }
        } catch (Throwable e) { }
        int added = 0;
        for (Uri u : uris) {
            try {
                String t = readUri(u);
                synchronized (shared) { shared.add(new String[]{uriName(u), t}); }
                added++;
            } catch (Throwable e) {
                Toast.makeText(this, "Could not read the shared file: " + e.getMessage(), Toast.LENGTH_LONG).show();
            }
        }
        if (uris.isEmpty()) {
            String t = i.getStringExtra(Intent.EXTRA_TEXT);
            if (t != null && t.trim().length() > 0) {
                String nm = i.getStringExtra(Intent.EXTRA_SUBJECT);
                if (nm == null) nm = i.getStringExtra(Intent.EXTRA_TITLE);
                synchronized (shared) { shared.add(new String[]{nm == null ? "Shared script" : nm, t}); }
                added++;
            }
        }
        setIntent(new Intent(this, MainActivity.class));   // handled: do not process it again on a restart
        if (added > 0 && web != null) web.evaluateJavascript("window.vsShared&&window.vsShared()", null);
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        if (req == REQ_FILE && chooser != null) {
            Uri[] r = WebChromeClient.FileChooserParams.parseResult(res, data);
            chooser.onReceiveValue(r);
            chooser = null;
        } else if (req == REQ_TREE) {
            if (res == RESULT_OK && data != null && data.getData() != null) {
                Uri u = data.getData();
                try {
                    getContentResolver().takePersistableUriPermission(u, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                } catch (Exception e) { }
                prefs.edit().putString("tree_" + pendingKind, u.toString()).commit();
                pickState = "ok";
            } else pickState = "cancelled";
        } else super.onActivityResult(req, res, data);
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("window.vsBack&&window.vsBack()", new ValueCallback<String>() {
            @Override
            public void onReceiveValue(String v) {
                if (!"true".equals(v)) moveTaskToBack(true);
            }
        });
    }

    /* ---------- request serving ---------- */

    private static WebResourceResponse plain(int code, String reason, String mime, String body) {
        try {
            return new WebResourceResponse(mime, "UTF-8", code, reason, new HashMap<String, String>(),
                    new java.io.ByteArrayInputStream(body.getBytes("UTF-8")));
        } catch (Exception e) { return null; }
    }

    private static String mimeOf(String p) {
        String l = p.toLowerCase();
        if (l.endsWith(".html")) return "text/html";
        if (l.endsWith(".js")) return "application/javascript";
        if (l.endsWith(".css")) return "text/css";
        if (l.endsWith(".json")) return "application/json";
        if (l.endsWith(".png")) return "image/png";
        if (l.endsWith(".svg")) return "image/svg+xml";
        if (l.endsWith(".mp3")) return "audio/mpeg";
        if (l.endsWith(".wav")) return "audio/wav";
        if (l.endsWith(".m4a")) return "audio/mp4";
        return "application/octet-stream";
    }

    private WebResourceResponse serve(String path, Map<String, String> reqHeaders) throws IOException {
        if (path == null || path.equals("/") || path.length() == 0) path = "/index.html";
        if (path.contains("..")) return plain(400, "Bad Request", "text/plain", "bad path");
        if (path.startsWith("/lib/") && (path.endsWith(".mp3") || path.endsWith(".wav") || path.endsWith(".m4a"))) {
            String ext = path.substring(path.length() - 3);
            String id = path.substring(5, path.length() - 4);
            if (!ID.matcher(id).matches()) return plain(400, "Bad Request", "text/plain", "bad id");
            File f = new File(podcasts, id + "." + ext);
            if (!f.isFile()) f = new File(new File(getCacheDir(), "play"), id + "." + ext);
            if (!f.isFile()) return plain(404, "Not Found", "text/plain", "not found");
            return serveFile(f, reqHeaders, mimeOfExt(ext));
        }
        String asset = "www" + path;
        InputStream in;
        try { in = getAssets().open(asset); }
        catch (IOException e) { return plain(404, "Not Found", "text/plain", "not found"); }
        Map<String, String> h = new HashMap<String, String>();
        h.put("Cache-Control", "no-cache");
        String m = mimeOf(path);
        boolean text = m.startsWith("text/") || m.equals("application/javascript") || m.equals("application/json") || m.equals("image/svg+xml");
        return new WebResourceResponse(m, text ? "UTF-8" : null, 200, "OK", h, in);
    }

    private static class Limited extends FilterInputStream {
        private long left;
        Limited(InputStream in, long n) { super(in); left = n; }
        @Override public int read() throws IOException {
            if (left <= 0) return -1;
            int r = super.read();
            if (r >= 0) left--;
            return r;
        }
        @Override public int read(byte[] b, int off, int len) throws IOException {
            if (left <= 0) return -1;
            int r = super.read(b, off, (int) Math.min(len, left));
            if (r > 0) left -= r;
            return r;
        }
    }

    private WebResourceResponse serveFile(File f, Map<String, String> reqHeaders, String mime) throws IOException {
        long total = f.length(), start = 0, end = total - 1;
        String range = null;
        if (reqHeaders != null) {
            for (Map.Entry<String, String> e : reqHeaders.entrySet())
                if ("range".equalsIgnoreCase(e.getKey())) range = e.getValue();
        }
        Map<String, String> h = new HashMap<String, String>();
        h.put("Accept-Ranges", "bytes");
        h.put("Content-Type", mime);
        h.put("Cache-Control", "no-store");
        if (range != null && range.startsWith("bytes=")) {
            String[] p = range.substring(6).split("-", 2);
            try {
                if (p[0].length() > 0) {
                    start = Long.parseLong(p[0].trim());
                    if (p.length > 1 && p[1].trim().length() > 0) end = Long.parseLong(p[1].trim());
                } else if (p.length > 1 && p[1].trim().length() > 0) {
                    start = Math.max(0, total - Long.parseLong(p[1].trim()));
                }
            } catch (NumberFormatException e) { start = 0; end = total - 1; }
            if (end > total - 1) end = total - 1;
            if (start > end || start >= total) {
                h.put("Content-Range", "bytes */" + total);
                return new WebResourceResponse(mime, null, 416, "Range Not Satisfiable", h,
                        new java.io.ByteArrayInputStream(new byte[0]));
            }
            long len = end - start + 1;
            FileInputStream fis = new FileInputStream(f);
            long skipped = 0;
            while (skipped < start) { long n = fis.skip(start - skipped); if (n <= 0) break; skipped += n; }
            h.put("Content-Range", "bytes " + start + "-" + end + "/" + total);
            h.put("Content-Length", String.valueOf(len));
            return new WebResourceResponse(mime, null, 206, "Partial Content", h, new Limited(fis, len));
        }
        h.put("Content-Length", String.valueOf(total));
        return new WebResourceResponse(mime, null, 200, "OK", h, new FileInputStream(f));
    }

    /* ---------- JS bridge ---------- */

    private String copyToDownloads(File src, String name, String mime) throws IOException {
        name = name.replaceAll("[\\\\/:*?\"<>|]", "_");
        if (Build.VERSION.SDK_INT >= 29) {
            ContentValues v = new ContentValues();
            v.put("_display_name", name);
            v.put("mime_type", mime);
            v.put("relative_path", "Download/Voice Studio");
            v.put("is_pending", 1);
            Uri base = Uri.parse("content://media/external/downloads");
            Uri u = getContentResolver().insert(base, v);
            if (u == null) throw new IOException("Downloads folder not available");
            OutputStream o = getContentResolver().openOutputStream(u);
            try { pipe(new FileInputStream(src), o); } finally { o.close(); }
            ContentValues d = new ContentValues();
            d.put("is_pending", 0);
            getContentResolver().update(u, d, null, null);
            return "Download/Voice Studio/" + name;
        }
        if (Build.VERSION.SDK_INT >= 23
                && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE}, REQ_STORAGE);
            throw new IOException("Allow storage access in the prompt, then tap Save again.");
        }
        File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "Voice Studio");
        dir.mkdirs();
        File dst = new File(dir, name);
        int n = 1;
        while (dst.exists()) { dst = new File(dir, name.replaceFirst("(\\.[^.]+)?$", " (" + (n++) + ")$1")); }
        FileOutputStream o = new FileOutputStream(dst);
        try { pipe(new FileInputStream(src), o); } finally { o.close(); }
        return "Download/Voice Studio/" + dst.getName();
    }

    private static void pipe(InputStream in, OutputStream out) throws IOException {
        try {
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        } finally { in.close(); }
    }

    private static String mimeOfExt(String ext) { return ext.equals("wav") ? "audio/wav" : ext.equals("m4a") ? "audio/mp4" : "audio/mpeg"; }
    private static final String[] EXTS = {"mp3", "wav", "m4a"};

    private File audioOf(String id) {
        File pd = new File(getCacheDir(), "play");
        for (String x : EXTS) { File f = new File(podcasts, id + "." + x); if (f.isFile()) return f; }
        for (String x : EXTS) { File f = new File(pd, id + "." + x); if (f.isFile()) return f; }
        return null;
    }

    /** WAV (24 kHz mono 16-bit, 44-byte header) -> .m4a. Tries HE-AAC first, then fallbacks. Returns a description of what was used. */
    private String encodeAac(File wav, File out, int kbps) throws Exception {
        String[] tries = {"HE-AAC|5|24000|" + kbps, "HE-AAC (48 kHz input)|5|48000|" + kbps, "AAC-LC|2|24000|" + Math.max(48, kbps * 2)};
        Exception last = null;
        for (String tr : tries) {
            String[] p = tr.split("\\|");
            try {
                aacOnce(wav, out, Integer.parseInt(p[1]), Integer.parseInt(p[2]), Integer.parseInt(p[3]));
                return p[0] + " " + p[3] + " kbps";
            } catch (Exception e) { last = e; out.delete(); }
        }
        throw new IOException("This phone's AAC encoder failed: " + (last == null ? "unknown" : last.getMessage()));
    }

    private void aacOnce(File wav, File out, int profile, int rate, int kbps) throws Exception {
        MediaCodec codec = null; MediaMuxer mux = null; InputStream in = null;
        try {
            MediaFormat f = MediaFormat.createAudioFormat("audio/mp4a-latm", rate, 1);
            f.setInteger(MediaFormat.KEY_AAC_PROFILE, profile);
            f.setInteger(MediaFormat.KEY_BIT_RATE, kbps * 1000);
            f.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 32768);
            codec = MediaCodec.createEncoderByType("audio/mp4a-latm");
            codec.configure(f, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
            codec.start();
            mux = new MediaMuxer(out.getPath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
            in = new FileInputStream(wav);
            long skipped = 0; while (skipped < 44) { long s = in.skip(44 - skipped); if (s <= 0) break; skipped += s; }
            long total = wav.length() - 44, readSrc = 0, pts = 0;
            opTotal = total; opDone = 0;
            byte[] src = new byte[8192], tmp = new byte[16384];
            int track = -1; boolean inDone = false, outDone = false, up = rate == 48000;
            MediaCodec.BufferInfo bi = new MediaCodec.BufferInfo();
            while (!outDone) {
                if (!inDone) {
                    int ix = codec.dequeueInputBuffer(10000);
                    if (ix >= 0) {
                        java.nio.ByteBuffer ib = codec.getInputBuffers()[ix];
                        ib.clear();
                        int want = up ? 4096 : 8192, n = in.read(src, 0, want);
                        if (n <= 0) { codec.queueInputBuffer(ix, 0, 0, pts, MediaCodec.BUFFER_FLAG_END_OF_STREAM); inDone = true; }
                        else {
                            n &= ~1; readSrc += n;
                            if (up) {
                                // 24 kHz -> 48 kHz by linear interpolation
                                int m = 0, samples = n / 2, prev = 0;
                                for (int i = 0; i < samples; i++) {
                                    int s = (short) ((src[2 * i] & 0xff) | (src[2 * i + 1] << 8));
                                    int mid = (prev + s) / 2;
                                    tmp[m++] = (byte) mid; tmp[m++] = (byte) (mid >> 8);
                                    tmp[m++] = (byte) s; tmp[m++] = (byte) (s >> 8);
                                    prev = s;
                                }
                                ib.put(tmp, 0, m);
                                codec.queueInputBuffer(ix, 0, m, pts, 0);
                                pts += (long) samples * 2 * 1000000L / rate;
                            } else {
                                ib.put(src, 0, n);
                                codec.queueInputBuffer(ix, 0, n, pts, 0);
                                pts += (long) (n / 2) * 1000000L / rate;
                            }
                            opDone = readSrc;
                        }
                    }
                }
                int ox = codec.dequeueOutputBuffer(bi, 10000);
                if (ox == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) { track = mux.addTrack(codec.getOutputFormat()); mux.start(); }
                else if (ox >= 0) {
                    java.nio.ByteBuffer ob = codec.getOutputBuffers()[ox];
                    if ((bi.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0) bi.size = 0;
                    if (bi.size > 0 && track >= 0) { ob.position(bi.offset); ob.limit(bi.offset + bi.size); mux.writeSampleData(track, ob, bi); }
                    codec.releaseOutputBuffer(ox, false);
                    if ((bi.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) outDone = true;
                }
            }
            if (track < 0) throw new IOException("encoder produced no audio");
        } finally {
            try { if (in != null) in.close(); } catch (Exception e) { }
            try { if (codec != null) { codec.stop(); codec.release(); } } catch (Exception e) { }
            try { if (mux != null) mux.stop(); } catch (Exception e) { }
            try { if (mux != null) mux.release(); } catch (Exception e) { }
        }
    }

    private Uri treeOf(String kind) {
        String s = prefs.getString("tree_" + kind, null);
        return s == null ? null : Uri.parse(s);
    }

    private static String labelOf(Uri tree) {
        try {
            String id = Uri.decode(DocumentsContract.getTreeDocumentId(tree));
            if (id.startsWith("primary:")) id = "Phone/" + id.substring(8);
            return id.replace(":", " / ");
        } catch (Exception e) { return tree.toString(); }
    }

    private Uri docUri(Uri tree, String docId) { return DocumentsContract.buildDocumentUriUsingTree(tree, docId); }

    private String readAll(InputStream in) throws IOException {
        java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream();
        pipe(in, bo);
        return bo.toString("UTF-8");
    }

    private void scanTree(Uri tree, JSONArray out) throws Exception {
        String parent = DocumentsContract.getTreeDocumentId(tree);
        Uri kids = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parent);
        Cursor c = getContentResolver().query(kids, new String[]{DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_SIZE}, null, null, null);
        Map<String, String[]> byName = new HashMap<String, String[]>();
        if (c != null) {
            try {
                while (c.moveToNext()) byName.put(c.getString(1), new String[]{c.getString(0), String.valueOf(c.getLong(2))});
            } finally { c.close(); }
        }
        for (Map.Entry<String, String[]> e : byName.entrySet()) {
            String n = e.getKey();
            if (n == null || !n.endsWith(".json")) continue;
            String base = n.substring(0, n.length() - 5);
            String ext = byName.containsKey(base + ".mp3") ? "mp3" : (byName.containsKey(base + ".wav") ? "wav" : (byName.containsKey(base + ".m4a") ? "m4a" : null));
            if (ext == null) continue;
            try {
                JSONObject o = new JSONObject(readAll(getContentResolver().openInputStream(docUri(tree, e.getValue()[0]))));
                String id = o.optString("id", "");
                if (!ID.matcher(id).matches()) { if (ID.matcher(base).matches()) id = base; else continue; }
                String[] a = byName.get(base + "." + ext);
                o.put("id", id);
                stripCaps(o, id);
                o.put("where", "folder");
                o.put("fmt", ext);
                o.put("size", Long.parseLong(a[1]));
                out.put(o);
                Ref r = new Ref();
                r.tree = tree; r.audioDoc = a[0]; r.metaDoc = e.getValue()[0]; r.ext = ext; r.size = Long.parseLong(a[1]);
                refs.put(id, r);
            } catch (Exception ex) { }
        }
        try {
            Uri sd = childDir(tree, "Scripts", false);
            if (sd != null) {
                Uri sk = DocumentsContract.buildChildDocumentsUriUsingTree(tree, DocumentsContract.getDocumentId(sd));
                Cursor sc = getContentResolver().query(sk, new String[]{DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                        DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_SIZE}, null, null, null);
                if (sc != null) {
                    try {
                        while (sc.moveToNext()) {
                            String nm = sc.getString(1);
                            if (nm == null || !(nm.endsWith(".json") || nm.endsWith(".txt"))) continue;
                            SRef sr = new SRef(); sr.tree = tree; sr.doc = sc.getString(0); sr.size = sc.getLong(2);
                            sRefs.put(nm, sr);
                        }
                    } finally { sc.close(); }
                }
            }
        } catch (Exception ex) { }
    }

    private void copyToFolder(final String id, final String fmt, final String metaJson, final Uri tree) {
        opState = "working"; opMsg = ""; opDone = 0;
        final File audio = new File(podcasts, id + "." + fmt);
        opTotal = audio.length();
        new Thread(new Runnable() {
            public void run() {
                try {
                    Uri parent = docUri(tree, DocumentsContract.getTreeDocumentId(tree));
                    String want = id;
                    try { want = cleanName(new JSONObject(metaJson).optString("fname", ""), id); } catch (Exception e) { }
                    String base = want; int k = 2;
                    while (nameTaken(parent, tree, base + "." + fmt) || nameTaken(parent, tree, base + ".json")) base = want + " (" + (k++) + ")";
                    Uri au = DocumentsContract.createDocument(getContentResolver(), parent, mimeOfExt(fmt), base + "." + fmt);
                    if (au == null) throw new IOException("the folder would not let me create a file");
                    OutputStream o = getContentResolver().openOutputStream(au, "w");
                    InputStream in = new FileInputStream(audio);
                    try {
                        byte[] buf = new byte[65536];
                        int n;
                        while ((n = in.read(buf)) > 0) { o.write(buf, 0, n); opDone += n; }
                    } finally { in.close(); o.close(); }
                    Uri mu = DocumentsContract.createDocument(getContentResolver(), parent, "application/json", base + ".json");
                    if (mu == null) throw new IOException("could not write the episode info file");
                    OutputStream mo = getContentResolver().openOutputStream(mu, "w");
                    try { mo.write(metaJson.getBytes("UTF-8")); } finally { mo.close(); }
                    audio.delete();
                    new File(podcasts, id + ".json").delete();
                    opState = "done";
                } catch (Exception e) { opMsg = String.valueOf(e.getMessage()); opState = "failed"; }
            }
        }).start();
    }

    private String scriptsJson() {
        JSONArray a = new JSONArray();
        try {
            java.util.HashSet<String> seen = new java.util.HashSet<String>();
            File[] fs = scriptsDir.listFiles();
            if (fs != null) for (File f : fs) {
                JSONObject o = new JSONObject();
                o.put("file", f.getName()); o.put("size", f.length()); o.put("mtime", f.lastModified()); o.put("where", "phone");
                a.put(o); seen.add(f.getName());
            }
            for (Map.Entry<String, SRef> e : sRefs.entrySet()) {
                if (seen.contains(e.getKey())) continue;
                JSONObject o = new JSONObject();
                o.put("file", e.getKey()); o.put("size", e.getValue().size); o.put("mtime", 0); o.put("where", "folder");
                a.put(o);
            }
        } catch (Exception e) { }
        return a.toString();
    }

    private Uri findChild(Uri tree, Uri dir, String name) {
        try {
            Uri kids = DocumentsContract.buildChildDocumentsUriUsingTree(tree, DocumentsContract.getDocumentId(dir));
            Cursor c = getContentResolver().query(kids, new String[]{DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                    DocumentsContract.Document.COLUMN_DISPLAY_NAME}, null, null, null);
            if (c == null) return null;
            try { while (c.moveToNext()) if (name.equals(c.getString(1))) return docUri(tree, c.getString(0)); } finally { c.close(); }
        } catch (Exception e) { }
        return null;
    }

    /** Best-effort copy of a script into the Scripts subfolder of the save folder. */
    private void mirrorScript(final String file, final String text) {
        final Uri tree = treeOf("save");
        if (tree == null) return;
        new Thread(new Runnable() {
            public void run() {
                try {
                    Uri sd = childDir(tree, "Scripts", true);
                    if (sd == null) return;
                    Uri old = findChild(tree, sd, file);
                    if (old != null) DocumentsContract.deleteDocument(getContentResolver(), old);
                    Uri d = DocumentsContract.createDocument(getContentResolver(), sd, file.endsWith(".json") ? "application/json" : "text/plain", file);
                    if (d == null) return;
                    OutputStream o = getContentResolver().openOutputStream(d, "w");
                    try { o.write(text.getBytes("UTF-8")); } finally { o.close(); }
                } catch (Exception e) { }
            }
        }).start();
    }

    static volatile String encInfo = "";
    static volatile String upState = "idle", upMsg = "";
    static volatile long upDone = 0, upTotal = 0;

    private static String err(Exception e) { return "ERR:" + (e.getMessage() == null ? e.toString() : e.getMessage()); }

    private class Bridge {
        @JavascriptInterface
        public String libList() {
            try {
                List<JSONObject> l = new ArrayList<JSONObject>();
                File[] fs = podcasts.listFiles();
                if (fs != null) for (File f : fs) {
                    if (!f.getName().endsWith(".json")) continue;
                    String id = f.getName().substring(0, f.getName().length() - 5);
                    File mp3 = audioOf(id);
                    if (mp3 == null) continue;
                    try {
                        FileInputStream in = new FileInputStream(f);
                        java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream();
                        pipe(in, bo);
                        JSONObject o = new JSONObject(bo.toString("UTF-8"));
                        o.put("id", id);
                        stripCaps(o, id);
                        o.put("size", mp3.length());
                        l.add(o);
                    } catch (Exception e) { }
                }
                Collections.sort(l, new Comparator<JSONObject>() {
                    public int compare(JSONObject a, JSONObject b) {
                        return b.optString("created").compareTo(a.optString("created"));
                    }
                });
                JSONArray arr = new JSONArray();
                for (JSONObject o : l) arr.put(o);
                return arr.toString();
            } catch (Exception e) { return "[]"; }
        }

        @JavascriptInterface
        public synchronized String libBegin(String id) {
            try {
                if (!ID.matcher(id).matches()) return "ERR:bad id";
                File f = new File(podcasts, id + ".mp3.part");
                open.put(id, new FileOutputStream(f));
                openFiles.put(id, f);
                return "OK";
            } catch (Exception e) { return err(e); }
        }

        @JavascriptInterface
        public synchronized String libAppend(String id, String b64) {
            try {
                OutputStream o = open.get(id);
                if (o == null) return "ERR:not open";
                o.write(Base64.decode(b64, Base64.DEFAULT));
                return "OK";
            } catch (Exception e) { return err(e); }
        }

        @JavascriptInterface
        public synchronized String libEnd(String id, String metaJson) {
            try {
                OutputStream o = open.remove(id);
                File part = openFiles.remove(id);
                if (o == null || part == null) return "ERR:not open";
                o.close();
                String fmt = "mp3"; int kbps = 32;
                try { JSONObject mj = new JSONObject(metaJson); String x = mj.optString("fmt"); if ("wav".equals(x) || "m4a".equals(x)) fmt = x; kbps = mj.optInt("kbps", 32); } catch (Exception e) { }
                if (fmt.equals("m4a")) {
                    final File wavSrc = new File(getCacheDir(), "enc_" + id + ".wav");
                    if (!part.renameTo(wavSrc)) throw new IOException("could not finish file");
                    opState = "working"; opMsg = ""; opDone = 0; opTotal = wavSrc.length();
                    final String fid = id, fmeta = metaJson; final int fk = kbps;
                    new Thread(new Runnable() {
                        public void run() {
                            try {
                                File outf = new File(podcasts, fid + ".m4a");
                                encInfo = "";
                                String used = encodeAac(wavSrc, outf, fk);
                                encInfo = used + "|" + outf.length();
                                wavSrc.delete();
                                JSONObject mj = new JSONObject(fmeta); mj.put("codec", used);
                                String mjs = mj.toString();
                                FileOutputStream m = new FileOutputStream(new File(podcasts, fid + ".json"));
                                try { m.write(mjs.getBytes("UTF-8")); } finally { m.close(); }
                                Uri tr = treeOf("save");
                                if (tr != null) copyToFolder(fid, "m4a", mjs, tr);
                                else { opMsg = used; opState = "done"; }
                            } catch (Exception e) { wavSrc.delete(); opMsg = String.valueOf(e.getMessage()); opState = "failed"; }
                        }
                    }).start();
                    return "OK";
                }
                File mp3 = new File(podcasts, id + "." + fmt);
                if (!part.renameTo(mp3)) throw new IOException("could not finish file");
                FileOutputStream m = new FileOutputStream(new File(podcasts, id + ".json"));
                try { m.write(metaJson.getBytes("UTF-8")); } finally { m.close(); }
                opState = "idle";
                Uri tree = treeOf("save");
                if (tree != null) copyToFolder(id, fmt, metaJson, tree);
                return "OK";
            } catch (Exception e) { return err(e); }
        }

        @JavascriptInterface
        public synchronized String libRename(String id, String title, String show) {
            try {
                if (!ID.matcher(id).matches()) return "ERR:bad id";
                File f = new File(podcasts, id + ".json");
                if (!f.isFile()) return "ERR:episode info not found";
                java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream();
                FileInputStream in = new FileInputStream(f);
                try { pipe(in, bo); } finally { in.close(); }
                JSONObject o = new JSONObject(bo.toString("UTF-8"));
                if (!o.has("origTitle")) o.put("origTitle", o.optString("title"));
                o.put("title", title); o.put("show", show);
                FileOutputStream m = new FileOutputStream(f);
                try { m.write(o.toString().getBytes("UTF-8")); } finally { m.close(); }
                return "OK";
            } catch (Exception e) { return err(e); }
        }

        /** Episodes to play after the current one; PlayerService reads this when one finishes. */
        @JavascriptInterface
        public void pQueue(String json) { prefs.edit().putString("queue", json == null ? "[]" : json).apply(); }

        /** Ids that finished playing in the service since the last call, comma separated. */
        @JavascriptInterface
        public String pDone() {
            synchronized (PlayerService.class) {
                String d = prefs.getString("done_ids", "");
                if (d.length() > 0) prefs.edit().remove("done_ids").apply();
                return d;
            }
        }

        @JavascriptInterface
        public void buildState(int count, int percent, String text) {
            if (count > 0) askNotificationPermission();
            BuildService.update(MainActivity.this, count, percent, text);
        }

        @JavascriptInterface
        public void notifyReady(String title, String text) {
            if (!visible) BuildService.notifyReady(MainActivity.this, title, text);
        }

        @JavascriptInterface
        public String libDelete(String id) {
            if (!ID.matcher(id).matches()) return "ERR:bad id";
            new File(podcasts, id + ".mp3").delete();
            new File(podcasts, id + ".wav").delete();
            new File(podcasts, id + ".m4a").delete();
            new File(podcasts, id + ".json").delete();
            new File(podcasts, id + ".caps.json").delete();
            capCache.remove(id);
            prefs.edit().remove("pos_" + id).apply();
            if (id.equals(PlayerService.sId)) {            // it is the episode on the lock screen: stop it
                Intent st = new Intent(PlayerService.A_STOP); st.putExtra("id", id);
                PlayerService.send(MainActivity.this, st, false);
            }
            File pd = new File(getCacheDir(), "play");
            new File(pd, id + ".mp3").delete();
            new File(pd, id + ".wav").delete();
            new File(pd, id + ".m4a").delete();
            Ref r = refs.remove(id);
            if (r != null) {
                try {
                    DocumentsContract.deleteDocument(getContentResolver(), docUri(r.tree, r.audioDoc));
                    DocumentsContract.deleteDocument(getContentResolver(), docUri(r.tree, r.metaDoc));
                } catch (Exception e) { return err(e); }
            }
            return "OK";
        }

        @JavascriptInterface
        public String libExport(String id, String name) {
            try {
                if (!ID.matcher(id).matches()) return "ERR:bad id";
                File f = audioOf(id);
                if (f == null) return "ERR:episode file missing";
                return "OK:" + copyToDownloads(f, name, mimeOfExt(f.getName().substring(f.getName().lastIndexOf('.') + 1)));
            } catch (Exception e) { return err(e); }
        }

        @JavascriptInterface
        public synchronized String exportBegin(String name, String mime) {
            try {
                String tok = "x" + System.nanoTime();
                File f = new File(getCacheDir(), tok + ".tmp");
                open.put(tok, new FileOutputStream(f));
                openFiles.put(tok, f);
                exportInfo.put(tok, new String[]{name, mime});
                return tok;
            } catch (Exception e) { return err(e); }
        }

        @JavascriptInterface
        public synchronized String exportAppend(String tok, String b64) { return libAppend(tok, b64); }

        @JavascriptInterface
        public synchronized String exportEnd(String tok) {
            File f = openFiles.remove(tok);
            try {
                OutputStream o = open.remove(tok);
                String[] info = exportInfo.remove(tok);
                if (o == null || f == null || info == null) return "ERR:not open";
                o.close();
                return "OK:" + copyToDownloads(f, info[0], info[1]);
            } catch (Exception e) { return err(e); }
            finally { if (f != null) f.delete(); }
        }

        @JavascriptInterface
        public String locations() {
            try {
                JSONObject o = new JSONObject();
                String[] ks = {"save", "play"};
                for (String k : ks) {
                    Uri u = treeOf(k);
                    if (u != null) { JSONObject x = new JSONObject(); x.put("label", labelOf(u)); o.put(k, x); } else o.put(k, JSONObject.NULL);
                }
                return o.toString();
            } catch (Exception e) { return "{\"save\":null,\"play\":null}"; }
        }

        @JavascriptInterface
        public void pickFolder(final String kind) {
            pendingKind = "play".equals(kind) ? "play" : "save";
            pickState = "waiting";
            runOnUiThread(new Runnable() {
                public void run() {
                    Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
                    i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                            | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
                    try { startActivityForResult(i, REQ_TREE); } catch (Exception e) { pickState = "cancelled"; }
                }
            });
        }

        @JavascriptInterface
        public String pickResult() {
            String s = pickState;
            if (!"waiting".equals(s)) pickState = "idle";
            return s;
        }

        @JavascriptInterface
        public String clearFolder(String kind) {
            String k = "play".equals(kind) ? "play" : "save", other = k.equals("save") ? "play" : "save";
            Uri u = treeOf(k);
            prefs.edit().remove("tree_" + k).commit();
            Uri o = treeOf(other);
            if (u != null && (o == null || !o.equals(u))) {
                try { getContentResolver().releasePersistableUriPermission(u, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION); } catch (Exception e) { }
            }
            refs.clear();
            return "OK";
        }

        @JavascriptInterface
        public String scanStart() {
            if ("working".equals(scanState)) return "OK";
            scanState = "working"; scanMsg = "";
            new Thread(new Runnable() {
                public void run() {
                    try {
                        JSONArray out = new JSONArray();
                        refs.clear(); sRefs.clear();
                        Uri a = treeOf("save"), b = treeOf("play");
                        if (a != null) scanTree(a, out);
                        if (b != null && !b.equals(a)) scanTree(b, out);
                        scanJson = out.toString();
                        scanState = "done";
                    } catch (Exception e) { scanMsg = String.valueOf(e.getMessage()); scanJson = "[]"; scanState = "failed"; }
                }
            }).start();
            return "OK";
        }

        @JavascriptInterface
        public String scanResult() {
            return "{\"state\":\"" + scanState + "\",\"msg\":" + JSONObject.quote(scanMsg) + ",\"eps\":" + scanJson + ",\"scripts\":" + scriptsJson() + "}";
        }

        @JavascriptInterface
        public String libPrepare(final String id) {
            if (!ID.matcher(id).matches()) return "ERR:bad id";
            if (audioOf(id) != null) { opState = "done"; return "OK"; }
            final Ref r = refs.get(id);
            if (r == null) return "ERR:That episode is no longer in the folder list. Reopen the Library.";
            opState = "working"; opMsg = ""; opDone = 0; opTotal = r.size;
            new Thread(new Runnable() {
                public void run() {
                    try {
                        File pd = new File(getCacheDir(), "play");
                        pd.mkdirs();
                        File[] old = pd.listFiles();
                        if (old != null) for (File f : old) f.delete();
                        File part = new File(pd, id + ".part");
                        InputStream in = getContentResolver().openInputStream(docUri(r.tree, r.audioDoc));
                        OutputStream o = new FileOutputStream(part);
                        try {
                            byte[] buf = new byte[65536];
                            int n;
                            while ((n = in.read(buf)) > 0) { o.write(buf, 0, n); opDone += n; }
                        } finally { in.close(); o.close(); }
                        if (!part.renameTo(new File(pd, id + "." + r.ext))) throw new IOException("could not finish file");
                        opState = "done";
                    } catch (Exception e) { opMsg = String.valueOf(e.getMessage()); opState = "failed"; }
                }
            }).start();
            return "OK";
        }

        @JavascriptInterface
        public String opStatus() {
            return "{\"state\":\"" + opState + "\",\"done\":" + opDone + ",\"total\":" + opTotal + ",\"msg\":" + JSONObject.quote(opMsg) + ",\"info\":" + JSONObject.quote(encInfo) + "}";
        }

        /** Test encode: JS uploads a WAV with libBegin/libAppend("aactest"), then calls this. Result is served at /lib/aactest.m4a. */
        @JavascriptInterface
        public synchronized String aacTest(final int kbps) {
            try {
                OutputStream o = open.remove("aactest");
                File part = openFiles.remove("aactest");
                if (o == null || part == null) return "ERR:not open";
                o.close();
                final File wavSrc = new File(getCacheDir(), "enc_aactest.wav");
                wavSrc.delete();
                if (!part.renameTo(wavSrc)) throw new IOException("could not finish file");
                opState = "working"; opMsg = ""; opDone = 0; opTotal = wavSrc.length();
                new Thread(new Runnable() {
                    public void run() {
                        try {
                            File pd = new File(getCacheDir(), "play"); pd.mkdirs();
                            File outf = new File(pd, "aactest.m4a"); outf.delete();
                            encInfo = "";
                            String used = encodeAac(wavSrc, outf, kbps);
                            encInfo = used + "|" + outf.length();
                            wavSrc.delete();
                            opMsg = encInfo; opState = "done";
                        } catch (Exception e) { wavSrc.delete(); opMsg = String.valueOf(e.getMessage()); opState = "failed"; }
                    }
                }).start();
                return "OK";
            } catch (Exception e) { return err(e); }
        }

        @JavascriptInterface
        public String scriptSave(String name, String text) {
            try {
                String base = cleanName(name, "Script");
                String ext = text.trim().startsWith("{") || text.trim().startsWith("[") ? ".json" : ".txt";
                scriptsDir.mkdirs();
                File[] old = scriptsDir.listFiles();
                if (old != null) for (File f : old) if (f.getName().equals(base + ".json") || f.getName().equals(base + ".txt")) f.delete();
                FileOutputStream o = new FileOutputStream(new File(scriptsDir, base + ext));
                try { o.write(text.getBytes("UTF-8")); } finally { o.close(); }
                mirrorScript(base + ext, text);
                return "OK:" + base + ext;
            } catch (Exception e) { return err(e); }
        }

        @JavascriptInterface
        public String scriptList() { return scriptsJson(); }

        @JavascriptInterface
        public String scriptRead(String file) {
            try {
                if (file.contains("/") || file.contains("\\")) return "ERR:bad name";
                File f = new File(scriptsDir, file);
                if (f.exists()) return "OK:" + readAll(new FileInputStream(f));
                SRef r = sRefs.get(file);
                if (r == null) return "ERR:That script is no longer there.";
                return "OK:" + readAll(getContentResolver().openInputStream(docUri(r.tree, r.doc)));
            } catch (Exception e) { return err(e); }
        }

        @JavascriptInterface
        public String scriptDelete(String file) {
            try {
                if (file.contains("/") || file.contains("\\")) return "ERR:bad name";
                new File(scriptsDir, file).delete();
                SRef r = sRefs.remove(file);
                if (r != null) DocumentsContract.deleteDocument(getContentResolver(), docUri(r.tree, r.doc));
                final String fn = file;
                Uri tree = treeOf("save");
                if (tree != null) { try { Uri sd = childDir(tree, "Scripts", false); if (sd != null) { Uri d = findChild(tree, sd, fn); if (d != null) DocumentsContract.deleteDocument(getContentResolver(), d); } } catch (Exception e) { } }
                return "OK";
            } catch (Exception e) { return err(e); }
        }

        @JavascriptInterface
        public String takeShared() {
            JSONArray arr = new JSONArray();
            synchronized (shared) {
                for (String[] s : shared) {
                    try { JSONObject o = new JSONObject(); o.put("name", s[0]); o.put("text", s[1]); arr.put(o); } catch (Exception e) { }
                }
                shared.clear();
            }
            return arr.toString();
        }

        @JavascriptInterface
        public String clipText() {
            final String[] out = new String[]{null};
            final java.util.concurrent.CountDownLatch done = new java.util.concurrent.CountDownLatch(1);
            runOnUiThread(new Runnable() {
                public void run() {
                    try {
                        ClipboardManager cm = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
                        ClipData cd = cm.getPrimaryClip();
                        StringBuilder sb = new StringBuilder();
                        if (cd != null) for (int i = 0; i < cd.getItemCount(); i++) {
                            CharSequence t = cd.getItemAt(i).coerceToText(MainActivity.this);
                            if (t != null) sb.append(t);
                        }
                        out[0] = sb.toString();
                    } catch (Throwable e) { out[0] = ""; }
                    done.countDown();
                }
            });
            try { done.await(3, java.util.concurrent.TimeUnit.SECONDS); } catch (InterruptedException e) { }
            return out[0] == null ? "" : out[0];
        }

        @JavascriptInterface
        public String copyText(final String text) {
            runOnUiThread(new Runnable() {
                public void run() {
                    ClipboardManager cm = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
                    cm.setPrimaryClip(ClipData.newPlainText("Voice Studio", text));
                }
            });
            return "OK";
        }

        @JavascriptInterface
        public void shareText(final String title, final String text) {
            runOnUiThread(new Runnable() {
                public void run() {
                    Intent i = new Intent(Intent.ACTION_SEND);
                    i.setType("text/plain");
                    i.putExtra(Intent.EXTRA_SUBJECT, title);
                    i.putExtra(Intent.EXTRA_TEXT, text);
                    try { startActivity(Intent.createChooser(i, title)); } catch (Exception e) { }
                }
            });
        }

        /* ---------- captions ---------- */

        /** Caption data for an episode as JSON text, or "" if it has none. */
        @JavascriptInterface
        public String capGet(String id) {
            try {
                if (!ID.matcher(id).matches()) return "";
                String c = capCache.get(id);
                if (c == null) {
                    File m = new File(podcasts, id + ".json");
                    if (m.isFile()) {
                        JSONObject o = new JSONObject(readAll(new FileInputStream(m)));
                        JSONObject cc = o.optJSONObject("caps");
                        if (cc != null) c = cc.toString();
                    }
                }
                if (c == null) {
                    File f = new File(podcasts, id + ".caps.json");
                    if (f.isFile()) c = readAll(new FileInputStream(f));
                }
                if (c == null) return "";
                capCache.put(id, c);
                return c;
            } catch (Exception e) { return ""; }
        }

        /** Store captions made after the fact (approximate ones for older episodes). */
        @JavascriptInterface
        public String capSave(String id, String json) {
            try {
                if (!ID.matcher(id).matches()) return "ERR:bad id";
                new JSONObject(json);                                  // must be valid JSON
                FileOutputStream o = new FileOutputStream(new File(podcasts, id + ".caps.json"));
                try { o.write(json.getBytes("UTF-8")); } finally { o.close(); }
                capCache.put(id, json);
                return "OK";
            } catch (Exception e) { return err(e); }
        }

        /* ---------- player (see PlayerService) ---------- */

        @JavascriptInterface
        public String pLoad(String id, String ext, String title, String show, int startMs, double rate, boolean auto, String chapters) {
            if (id == null || !ID.matcher(id).matches()) return "ERR:bad id";
            if (!"wav".equals(ext) && !"m4a".equals(ext)) ext = "mp3";
            askNotificationPermission();
            Intent i = new Intent(PlayerService.A_LOAD);
            i.putExtra("id", id); i.putExtra("ext", ext); i.putExtra("title", title); i.putExtra("show", show);
            i.putExtra("startMs", startMs); i.putExtra("rate", rate); i.putExtra("auto", auto); i.putExtra("chapters", chapters);
            PlayerService.send(MainActivity.this, i, true);
            return "OK";
        }

        @JavascriptInterface public void pPlay() { PlayerService.send(MainActivity.this, new Intent(PlayerService.A_PLAY), true); }
        @JavascriptInterface public void pPause() { PlayerService.send(MainActivity.this, new Intent(PlayerService.A_PAUSE), false); }
        @JavascriptInterface public void pToggle() { PlayerService.send(MainActivity.this, new Intent(PlayerService.A_TOGGLE), true); }
        @JavascriptInterface public void pSeek(int ms) { PlayerService.send(MainActivity.this, new Intent(PlayerService.A_SEEK).putExtra("ms", ms), false); }
        @JavascriptInterface public void pSkip(int ms) { PlayerService.send(MainActivity.this, new Intent(PlayerService.A_SKIP).putExtra("ms", ms), false); }
        @JavascriptInterface public void pChapter(int dir) { PlayerService.send(MainActivity.this, new Intent(PlayerService.A_CHAPTER).putExtra("dir", dir), false); }
        @JavascriptInterface public void pRate(double r) { PlayerService.send(MainActivity.this, new Intent(PlayerService.A_RATE).putExtra("rate", r), false); }
        /** minutes; 0 = off; -1 = at the end of the current section */
        @JavascriptInterface public void pSleep(int min) { PlayerService.send(MainActivity.this, new Intent(PlayerService.A_SLEEP).putExtra("min", min), false); }
        @JavascriptInterface public void pStop() { PlayerService.send(MainActivity.this, new Intent(PlayerService.A_STOP), false); }
        @JavascriptInterface public String pState() { return PlayerService.stateJson(); }

        /** Where the last listen stopped, in ms; -1 if never played. */
        @JavascriptInterface
        public int pSavedPos(String id) { return prefs.getInt("pos_" + id, -1); }

        /** Listening options: hp_dbl, hp_tri (headset taps), rewind (seconds to back up after a long pause). */
        @JavascriptInterface
        public void pSetOpt(String key, String val) {
            if ("hp_dbl".equals(key) || "hp_tri".equals(key)) prefs.edit().putString(key, val).apply();
            else if ("rewind".equals(key)) { try { prefs.edit().putInt("rewind", Math.max(0, Math.min(30, Integer.parseInt(val)))).apply(); } catch (Exception e) { } }
        }

        @JavascriptInterface
        public String pGetOpt(String key) {
            if ("hp_dbl".equals(key)) return prefs.getString(key, "toggle");
            if ("hp_tri".equals(key)) return prefs.getString(key, "back15");
            if ("rewind".equals(key)) return String.valueOf(prefs.getInt("rewind", 3));
            return "";
        }

        @JavascriptInterface
        public String appVersion() {
            try {
                android.content.pm.PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
                return "{\"name\":\"" + pi.versionName + "\",\"code\":" + pi.versionCode + "}";
            } catch (Exception e) { return "{\"name\":\"0\",\"code\":0}"; }
        }

        @JavascriptInterface
        public String updateStatus() {
            return "{\"state\":\"" + upState + "\",\"done\":" + upDone + ",\"total\":" + upTotal
                    + ",\"msg\":" + JSONObject.quote(upMsg) + "}";
        }

        @JavascriptInterface
        public String updateDownload(final String url) {
            if (url == null || !url.toLowerCase(java.util.Locale.US).startsWith("https://github.com/thebadgamer98/voice-studio/releases/download/"))
                return "ERR:Update URL is not from the Voice Studio GitHub releases.";
            if ("downloading".equals(upState)) return "OK";
            upState = "downloading"; upMsg = ""; upDone = 0; upTotal = 0;
            new Thread(new Runnable() {
                public void run() {
                    try {
                        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                        c.setConnectTimeout(15000);
                        c.setReadTimeout(30000);
                        c.setInstanceFollowRedirects(true);
                        if (c.getResponseCode() != 200) throw new IOException("HTTP " + c.getResponseCode());
                        upTotal = c.getContentLength();
                        File dst = new File(getCacheDir(), "update.apk");
                        InputStream in = c.getInputStream();
                        OutputStream o = new FileOutputStream(dst);
                        try {
                            byte[] buf = new byte[65536];
                            int n;
                            while ((n = in.read(buf)) > 0) { o.write(buf, 0, n); upDone += n; }
                        } finally { o.close(); in.close(); }
                        if (dst.length() < 100000) throw new IOException("downloaded file is too small to be the app");
                        upState = "ready";
                    } catch (Exception e) { upMsg = String.valueOf(e.getMessage()); upState = "failed"; }
                }
            }).start();
            return "OK";
        }

        @JavascriptInterface
        public String updateInstall() {
            try {
                File apk = new File(getCacheDir(), "update.apk");
                if (!"ready".equals(upState) || !apk.isFile()) return "ERR:No downloaded update to install.";
                PackageInstaller pi = getPackageManager().getPackageInstaller();
                PackageInstaller.SessionParams sp = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                int sid = pi.createSession(sp);
                PackageInstaller.Session s = pi.openSession(sid);
                OutputStream o = s.openWrite("voice_studio", 0, apk.length());
                pipe(new FileInputStream(apk), o);
                s.fsync(o);
                o.close();
                Intent i = new Intent(MainActivity.this, InstallReceiver.class);
                i.setAction("com.thebadgamer.voicestudio.INSTALL_STATUS");
                // FLAG_MUTABLE (1<<25): the system adds the status extras to this intent.
                PendingIntent pend = PendingIntent.getBroadcast(MainActivity.this, sid, i, PendingIntent.FLAG_UPDATE_CURRENT | 0x02000000);
                upState = "installing"; upMsg = "";
                s.commit(pend.getIntentSender());
                s.close();
                return "OK";
            } catch (Exception e) { upState = "failed"; upMsg = String.valueOf(e.getMessage()); return err(e); }
        }

        @JavascriptInterface
        public void keepAwake(final boolean on) {
            runOnUiThread(new Runnable() {
                public void run() {
                    if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                }
            });
        }

        @JavascriptInterface
        public void toast(final String t) {
            runOnUiThread(new Runnable() { public void run() { Toast.makeText(MainActivity.this, t, Toast.LENGTH_SHORT).show(); } });
        }
    }
}
