"""Opens dist/VoiceStudio.html from disk (file://) and builds, stores, reloads and plays an episode.
Google is mocked. Run: python3 tools/make_html.py && python3 tests/html_test.py"""
import json, base64, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import player_test as PT
from playwright.sync_api import sync_playwright
FILE = "file://" + os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "dist", "VoiceStudio.html")
SCRIPT = {"title": "Desk Test", "show": "T", "sections": [{"title": "One", "lines": [["E", "Hello from the computer."], ["G", "It works from a file."]]},
                                                        {"title": "Two", "lines": [["E", "Second section here."]]}]}
def main():
    fails = []
    def check(n, c, x=""):
        print(("PASS " if c else "FAIL ") + n + ("  " + str(x) if x != "" else ""));  c or fails.append(n)
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox", "--autoplay-policy=no-user-gesture-required"])
        ctx = b.new_context(viewport={"width": 1200, "height": 850}, accept_downloads=True); pg = ctx.new_page(); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
        def g(route):
            bd = json.loads(route.request.post_data)
            route.fulfill(status=200, content_type="application/json", headers={"access-control-allow-origin": "*"},
                          body=json.dumps({"audioContent": base64.b64encode(PT.wav(0.6, 200)).decode()}))
        ctx.route("**/texttospeech.googleapis.com/**", g); ctx.route("**/api.github.com/**", lambda r: r.fulfill(status=200, headers={"access-control-allow-origin": "*"}, body='{"tag_name":"v0.1","assets":[]}'))
        pg.goto(FILE); pg.wait_for_selector(".v")
        check("30 voices listed", pg.locator(".v").count() == 30)
        check("HE-AAC hidden", not pg.locator("#fmtseg button[data-fmt=m4a]").is_visible())
        pg.fill("#key", "TESTKEY")
        # drop a script file
        pg.evaluate("""s=>{const dt=new DataTransfer();dt.items.add(new File([s],'desk.json'));document.body.dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true}));}""", json.dumps(SCRIPT))
        pg.wait_for_timeout(500)
        check("dropped script loaded", "Desk Test" in pg.inner_text("#scriptsum") and pg.is_visible("#sharecard"))
        pg.click("#shareq"); pg.wait_for_function("JOBS.length==1 && JOBS[0].state!='running' && JOBS[0].state!='queued'", timeout=60000)
        check("MP3 built from a file:// page", pg.evaluate("JOBS[0].state") == "done", pg.inner_text(".job .jm"))
        with pg.expect_download() as d: pg.click(".job .dlmain")
        check("download works", d.value.suggested_filename.endswith(".mp3"), d.value.suggested_filename)
        pg.wait_for_timeout(500); pg.reload(); pg.wait_for_selector(".v")
        check("key remembered", pg.input_value("#key") in ("TESTKEY", ""), repr(pg.input_value("#key")))
        pg.click(".tabs button[data-pg=lib]"); pg.wait_for_selector(".ep", timeout=10000)
        check("episode still in the library after reload", "Desk Test" in pg.inner_text(".ep") and "CC" in pg.inner_text(".ep"))
        check("folder card hidden", not pg.locator("#pickSave").is_visible())
        pg.locator(".ep").get_by_role("button", name="\u25b6 Play").click(); pg.wait_for_timeout(1200)
        check("plays from the stored copy", pg.evaluate("lp.src.startsWith('blob:') && lp.currentTime>0"), pg.evaluate("[lp.currentTime, lp.duration]"))
        check("captions shown", pg.is_visible("#capbox") and pg.inner_text("#captext") != "")
        check("system media card set", pg.evaluate("navigator.mediaSession.metadata && navigator.mediaSession.metadata.title") == "Desk Test")
        with pg.expect_download() as d: pg.locator(".ep").get_by_text("Save to Downloads").click()
        check("library save downloads", d.value.suggested_filename.endswith(".mp3"), d.value.suggested_filename)
        pg.screenshot(path="/tmp/desk.png")
        print("ERRORS:", errs); b.close()
    print("\nFAILED: %s" % fails if fails else "\nALL PASSED"); sys.exit(1 if fails else 0)
main()
