#!/usr/bin/env python3
"""Packs the web app into one self-contained file: dist/VoiceStudio.html. Run from the repo root (build_apk.sh does)."""
import base64, os, re, sys
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
def read(*p):
    with open(os.path.join(ROOT, *p), encoding="utf-8") as f: return f.read()
def safe(js):                       # a literal </script inside a script would end the tag early
    return re.sub(r"</(script)", r"<\\/\1", js, flags=re.I)

manifest = read("android", "AndroidManifest.xml")
name = re.search(r'versionName="([^"]+)"', manifest).group(1)
code = re.search(r'versionCode="([^"]+)"', manifest).group(1)
html = read("www", "index.html")

css = '<style>\n' + read("www", "style.css") + '\n</style>'
assert '<link rel="stylesheet" href="style.css">' in html
html = html.replace('<link rel="stylesheet" href="style.css">', css)

head = ('<script type="text/plain" id="src-lame">' + safe(read("www", "lame.min.js")) + '</script>\n'
        '<script type="text/plain" id="src-worker">' + safe(read("www", "mp3worker.js")) + '</script>\n'
        '<script>window.VS_VERSION={name:"' + name + '",code:' + code + '};window.VS_INLINE={lame:()=>document.getElementById("src-lame").textContent,'
        'worker:()=>document.getElementById("src-worker").textContent};</script>\n')

tags = '\n'.join('<script src="%s"></script>' % n for n in ("clips.js", "default_script.js", "captions.js", "app.js", "player.js", "library.js"))
assert tags in html, "script tags in index.html changed; update tools/make_html.py"
scripts = [("www", "clips.js"), ("www", "default_script.js"), ("www", "captions.js"), ("tools", "desktop.js"), ("www", "app.js"), ("www", "player.js"), ("www", "library.js")]
html = html.replace(tags, head + '\n'.join('<script>\n' + safe(read(*s)) + '\n</script>' for s in scripts))

out = os.path.join(ROOT, "dist", "VoiceStudio.html")
with open(out, "w", encoding="utf-8") as f: f.write(html)
print("wrote %s (%.1f MB, v%s)" % (out, os.path.getsize(out) / 1048576, name))
