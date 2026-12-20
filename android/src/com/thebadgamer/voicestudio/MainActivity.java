package com.thebadgamer.voicestudio;

import android.Manifest;
import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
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
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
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
    private static final int REQ_FILE = 41, REQ_STORAGE = 42;
    private static final Pattern ID = Pattern.compile("[A-Za-z0-9_-]{1,64}");

    private WebView web;
    private ValueCallback<Uri[]> chooser;
    private File podcasts;
    private final Map<String, OutputStream> open = new HashMap<String, OutputStream>();
    private final Map<String, File> openFiles = new HashMap<String, File>();
    private final Map<String, String[]> exportInfo = new HashMap<String, String[]>();

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        podcasts = new File(getFilesDir(), "podcasts");
        podcasts.mkdirs();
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
        if (b == null) web.loadUrl("https://" + HOST + "/index.html");
        else web.restoreState(b);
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
        return "application/octet-stream";
    }

    private WebResourceResponse serve(String path, Map<String, String> reqHeaders) throws IOException {
        if (path == null || path.equals("/") || path.length() == 0) path = "/index.html";
        if (path.contains("..")) return plain(400, "Bad Request", "text/plain", "bad path");
        if (path.startsWith("/lib/") && path.endsWith(".mp3")) {
            String id = path.substring(5, path.length() - 4);
            if (!ID.matcher(id).matches()) return plain(400, "Bad Request", "text/plain", "bad id");
            File f = new File(podcasts, id + ".mp3");
            if (!f.isFile()) return plain(404, "Not Found", "text/plain", "not found");
            return serveFile(f, reqHeaders);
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

    private WebResourceResponse serveFile(File f, Map<String, String> reqHeaders) throws IOException {
        long total = f.length(), start = 0, end = total - 1;
        String range = null;
        if (reqHeaders != null) {
            for (Map.Entry<String, String> e : reqHeaders.entrySet())
                if ("range".equalsIgnoreCase(e.getKey())) range = e.getValue();
        }
        Map<String, String> h = new HashMap<String, String>();
        h.put("Accept-Ranges", "bytes");
        h.put("Content-Type", "audio/mpeg");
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
                return new WebResourceResponse("audio/mpeg", null, 416, "Range Not Satisfiable", h,
                        new java.io.ByteArrayInputStream(new byte[0]));
            }
            long len = end - start + 1;
            FileInputStream fis = new FileInputStream(f);
            long skipped = 0;
            while (skipped < start) { long n = fis.skip(start - skipped); if (n <= 0) break; skipped += n; }
            h.put("Content-Range", "bytes " + start + "-" + end + "/" + total);
            h.put("Content-Length", String.valueOf(len));
            return new WebResourceResponse("audio/mpeg", null, 206, "Partial Content", h, new Limited(fis, len));
        }
        h.put("Content-Length", String.valueOf(total));
        return new WebResourceResponse("audio/mpeg", null, 200, "OK", h, new FileInputStream(f));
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
                    File mp3 = new File(podcasts, id + ".mp3");
                    if (!mp3.isFile()) continue;
                    try {
                        FileInputStream in = new FileInputStream(f);
                        java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream();
                        pipe(in, bo);
                        JSONObject o = new JSONObject(bo.toString("UTF-8"));
                        o.put("id", id);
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
                File mp3 = new File(podcasts, id + ".mp3");
                if (!part.renameTo(mp3)) throw new IOException("could not finish file");
                FileOutputStream m = new FileOutputStream(new File(podcasts, id + ".json"));
                try { m.write(metaJson.getBytes("UTF-8")); } finally { m.close(); }
                return "OK";
            } catch (Exception e) { return err(e); }
        }

        @JavascriptInterface
        public String libDelete(String id) {
            if (!ID.matcher(id).matches()) return "ERR:bad id";
            new File(podcasts, id + ".mp3").delete();
            new File(podcasts, id + ".json").delete();
            return "OK";
        }

        @JavascriptInterface
        public String libExport(String id, String name) {
            try {
                if (!ID.matcher(id).matches()) return "ERR:bad id";
                File f = new File(podcasts, id + ".mp3");
                if (!f.isFile()) return "ERR:episode file missing";
                return "OK:" + copyToDownloads(f, name, "audio/mpeg");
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
