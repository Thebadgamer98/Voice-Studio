"""Library (search/sort/group/played/rename/Up next), auto-play, build notifications and queue restore.
Uses the mock phone bridge, then real auto-advance in dist/VoiceStudio.html. Run: python3 tests/library_test.py"""
import json, base64, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import player_test as PT
from playwright.sync_api import sync_playwright
HERE = os.path.dirname(os.path.abspath(__file__))
MOCK2 = """
(function(){ const a=window.Android; window.__q=[]; window.__done=''; window.__build=[]; window.__ready=[];
 a.libRename=(id,t,s)=>{const m=window.__lib[id].meta; m.origTitle=m.origTitle||m.title; m.title=t; m.show=s; return 'OK'};
 a.pQueue=j=>{window.__q=JSON.parse(j)}; a.pDone=()=>{const d=window.__done; window.__done=''; return d};
 a.buildState=(n,p,t)=>window.__build.push([n,p,t]); a.notifyReady=(t,x)=>window.__ready.push([t,x]);
 const eps=[['e1','Zebra Line','Rails',100,'2026-01-03'],['e2','Alpine Pass','Rails',300,'2026-01-02'],['e3','Bay Ferries','Water',200,'2026-01-01']];
 eps.forEach(([id,title,show,secs,d])=>{window.__lib[id]={chunks:[],meta:{id,title,show,secs,fmt:'mp3',size:1000,created:d+'T00:00:00Z',voices:'x'}}});
})();
"""
SC = {"title": "Queued One", "show": "T", "sections": [{"title": "A", "lines": [["E", "Hello there."], ["G", "Good morning to you."]]}]}
def main():
    fails = []
    def check(n, c, x=""):
        print(("PASS " if c else "FAIL ") + n + ("  " + str(x) if x != "" else "")); c or fails.append(n)
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox", "--autoplay-policy=no-user-gesture-required"])
        ctx = b.new_context(viewport={"width": 400, "height": 850}); pg = ctx.new_page(); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        ctx.add_init_script(PT.MOCK); ctx.add_init_script(MOCK2)
        def g(route):
            route.fulfill(status=200, content_type="application/json", headers={"access-control-allow-origin": "*"},
                          body=json.dumps({"audioContent": base64.b64encode(PT.wav(0.6, 200)).decode()}))
        ctx.route("**/texttospeech.googleapis.com/**", g); ctx.route("**/api.github.com/**", lambda r: r.fulfill(status=404, body="{}"))
        pg.goto("http://127.0.0.1:8766/index.html"); pg.wait_for_selector(".v")
        titles = lambda: pg.eval_on_selector_all("#eps .ep .t", "e=>e.map(x=>x.childNodes[0].textContent)")
        pg.click(".tabs button[data-pg=lib]"); pg.wait_for_selector(".ep")
        check("grouped by show", pg.eval_on_selector_all(".showhd", "e=>e.map(x=>x.textContent)") == ["Rails", "Water"])
        pg.uncheck("#libgroup"); pg.select_option("#libsort", "title")
        check("sort by title", titles() == ["Alpine Pass", "Bay Ferries", "Zebra Line"], titles())
        pg.fill("#libq", "water"); check("search matches show", titles() == ["Bay Ferries"], titles()); pg.fill("#libq", "")
        pg.select_option("#libsort", "new")
        ep = lambda t: pg.locator("#eps .ep", has_text=t)
        ep("Alpine Pass").get_by_text("Mark played").click()
        pg.click("#libfilter button[data-f=unplayed]"); check("unplayed filter", titles() == ["Zebra Line", "Bay Ferries"], titles())
        pg.click("#libfilter button[data-f=played]"); check("played filter", titles() == ["Alpine Pass"], titles())
        pg.click("#libfilter button[data-f=all]")
        ep("Bay Ferries").get_by_text("Rename").click(); pg.fill(".rename .rt", "Bay Boats"); pg.fill(".rename .rs", "Water"); pg.click(".rsave")
        check("rename", "Bay Boats" in titles() and pg.evaluate("window.__lib.e3.meta.origTitle") == "Bay Ferries", titles())
        ep("Zebra Line").get_by_text("Play", exact=False).first.click(); pg.wait_for_timeout(600)
        q = [x["title"] for x in pg.evaluate("window.__q")]
        check("auto queue: unplayed episodes below, played skipped", q == ["Bay Boats"], q)
        ep("Alpine Pass").get_by_text("+ Up next").click(); pg.wait_for_timeout(200)
        q = [x["title"] for x in pg.evaluate("window.__q")]
        check("Up next goes first", q == ["Alpine Pass", "Bay Boats"] and pg.is_visible("#upcard") and "Alpine" in pg.inner_text("#upline"), q)
        pg.screenshot(path="/tmp/lib.png", full_page=True)
        # the service finishes e1 and moves to e2 by itself
        pg.wait_for_timeout(3600)
        pg.evaluate("window.__done='e1';window.__pl.id='e2';window.__pl.pos=0;window.__pl.dur=300000;window.__pl.playing=true"); pg.wait_for_timeout(2200)
        check("page follows the next episode", pg.inner_text("#nowtitle") == "Alpine Pass", pg.inner_text("#nowtitle"))
        check("finished one marked played", "played" in ep("Zebra Line").inner_text())
        check("Up next entry used up", pg.is_hidden("#upcard"))
        pg.click("#menubtn"); pg.click("#menu button[data-m=settings]"); pg.uncheck("#auto_next"); pg.wait_for_timeout(100)
        check("auto-play off empties the queue", pg.evaluate("window.__q") == [])
        # builds: notifications + restore after restart
        pg.click(".tabs button[data-pg=studio]"); pg.fill("#key", "TESTKEY"); pg.evaluate("document.getElementById('pastebox').open=true")
        pg.fill("#paste", json.dumps(SC)); pg.click("#usepaste"); pg.click("#build")
        pg.wait_for_function("JOBS[0].state=='done'", timeout=60000); pg.wait_for_timeout(1300)
        bs = pg.evaluate("window.__build")
        check("progress notification started and ended", bs[0][0] == 1 and bs[-1][0] == 0, (bs[0], bs[-1]))
        check("ready notice", pg.evaluate("window.__ready")[0][0] == "Podcast ready")
        check("finished builds are not remembered", pg.evaluate("localStorage.getItem('vs_queue')") is None)
        pg.evaluate("localStorage.setItem('vs_queue', JSON.stringify([{sc:%s,asg:S.assign,rt:1,fmt:'mp3',kbps:32}]))" % json.dumps(SC))
        pg.reload(); pg.wait_for_selector(".v"); pg.wait_for_timeout(300)
        check("interrupted build offered again", pg.locator(".job").count() == 1 and "Interrupted" in pg.inner_text(".job"))
        pg.fill("#key", "TESTKEY"); pg.locator(".job").get_by_role("button", name="Try again").click(); pg.wait_for_function("JOBS[0].state=='done'", timeout=60000)
        check("retry after restart completes", True)

        # ---- real playback: the computer version moves on by itself
        ctx2 = b.new_context(); d = ctx2.new_page(); d.on("pageerror", lambda e: errs.append(str(e)))
        ctx2.route("**/texttospeech.googleapis.com/**", g); ctx2.route("**/api.github.com/**", lambda r: r.fulfill(status=404, body="{}"))
        d.goto("file://" + os.path.join(HERE, "..", "dist", "VoiceStudio.html")); d.wait_for_selector(".v")
        d.fill("#key", "TESTKEY"); d.evaluate("document.getElementById('pastebox').open=true")
        for t in ["First", "Second"]:
            d.fill("#paste", json.dumps(dict(SC, title=t))); d.click("#usepaste"); d.click("#build")
            d.wait_for_function("JOBS.every(j=>j.state=='done')", timeout=60000)
        d.click(".tabs button[data-pg=lib]"); d.wait_for_selector(".ep")
        d.locator(".ep", has_text="Second").get_by_text("Play", exact=False).first.click()
        d.wait_for_function("document.getElementById('nowtitle').textContent=='First' && !lp.paused", timeout=30000)
        check("computer version auto-plays the next one", True)
        check("and marks the first as played", "played" in d.locator(".ep", has_text="Second").inner_text())
        print("ERRORS:", errs); b.close()
    print("\nFAILED: %s" % fails if fails else "\nALL PASSED"); sys.exit(1 if fails else 0)
main()
