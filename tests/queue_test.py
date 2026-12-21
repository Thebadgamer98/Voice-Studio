"""Build queue + share-to-app test (mock Android bridge). Run: python3 tests/queue_test.py"""
import json, base64, sys, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import player_test as PT
from playwright.sync_api import sync_playwright

EXTRA = """
(function(){
 const of = window.fetch.bind(window); window.__inflight = 0; window.__maxInflight = 0;
 window.fetch = function(u, o){ if (String(u).indexOf('texttospeech') < 0) return of(u, o);
   window.__inflight++; window.__maxInflight = Math.max(window.__maxInflight, window.__inflight);
   return new Promise(r => setTimeout(r, 120)).then(() => of(u, o)).finally(() => { window.__inflight--; }); };
 window.__shared = [];
 window.Android.takeShared = function(){ const x = JSON.stringify(window.__shared); window.__shared = []; return x; };
})();
"""
def script(title, n=8):
    return json.dumps({"title": title, "show": "T", "sections": [{"title": "A", "lines": [["E" if i % 2 == 0 else "G", "Line %d of %s with a few words in it." % (i, title)] for i in range(n)]}]})

def main():
    fails = []
    def check(name, cond, extra=""):
        print(("PASS " if cond else "FAIL ") + name + (("  " + str(extra)) if extra != "" else ""))
        if not cond: fails.append(name)
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
        ctx = b.new_context(viewport={"width": 400, "height": 850}); pg = ctx.new_page(); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        ctx.add_init_script(PT.MOCK); ctx.add_init_script("window.addEventListener('DOMContentLoaded',()=>{});")
        def g(route):
            bd = json.loads(route.request.post_data)
            route.fulfill(status=200, content_type="application/json", headers={"access-control-allow-origin": "*"},
                          body=json.dumps({"audioContent": base64.b64encode(PT.wav(0.2 + len(bd["input"]["text"]) / 600, 200)).decode()}))
        ctx.route("**/texttospeech.googleapis.com/**", g); ctx.route("**/api.github.com/**", lambda r: r.fulfill(status=404, body="{}"))
        pg.goto("http://127.0.0.1:8766/index.html"); pg.wait_for_selector(".v")
        pg.evaluate(EXTRA.replace("window.Android.takeShared", "window.Android.takeShared"))
        # EXTRA ran after page scripts: wrap fetch now (fine, app calls window.fetch at call time)
        pg.fill("#key", "TESTKEY"); pg.evaluate("document.getElementById('pastebox').open=true")

        # ---- share: three files, one fenced text, one broken
        shared = [{"name": "Alpha.json", "text": script("Alpha")}, {"name": "Beta.json", "text": script("Beta")},
                  {"name": "Gamma", "text": "Here is your script:\n```json\n" + script("Gamma") + "\n```\nEnjoy"},
                  {"name": "Bad.json", "text": "{ not json"}]
        pg.evaluate("s=>{window.__shared=s; window.vsShared();}", shared)
        check("share card shown", pg.is_visible("#sharecard"))
        check("three good scripts listed, one error", pg.locator("#sharelist .sum").count() == 3 and pg.locator("#sharelist .msg.err").count() == 1, pg.inner_text("#sharelist")[:120])
        check("fenced text accepted", "Gamma" in pg.inner_text("#sharelist"))
        check("first shared script loaded in step 2", "Alpha" in pg.inner_text("#scriptsum"))
        check("shared scripts saved to library", len(pg.evaluate("Object.keys(window.__scr||{})")) == 3, pg.evaluate("Object.keys(window.__scr||{})"))
        check("queue button text", pg.inner_text("#shareq").startswith("Build all 3"), pg.inner_text("#shareq"))

        # ---- queue them: default 2 at once
        pg.click("#shareq"); pg.wait_for_timeout(250)
        st = pg.evaluate("JOBS.map(j=>j.state)")
        check("two run at once, third waits", st.count("running") == 2 and st.count("queued") == 1, st)
        check("build button offers to add another", "Add another" in pg.inner_text("#build"), pg.inner_text("#build"))
        check("screen kept on while building", pg.evaluate("window.__calls.filter(c=>c[0]=='keepAwake').pop()[1]") is True)
        # duplicate guard
        pg.fill("#paste", script("Beta")); pg.click("#usepaste"); pg.click("#build"); pg.wait_for_timeout(100)
        check("same podcast twice is refused", "already" in pg.inner_text("#bmsg"), pg.inner_text("#bmsg"))
        # a different, 4th: add and then cancel it while waiting
        pg.fill("#paste", script("Delta")); pg.click("#usepaste"); pg.click("#build"); pg.wait_for_timeout(100)
        check("four jobs, still max two running", pg.evaluate("JOBS.length") == 4 and pg.evaluate("JOBS.filter(j=>j.state=='running').length") == 2)
        pg.locator(".job").nth(3).get_by_text("Remove from queue").click(); pg.wait_for_timeout(100)
        check("waiting job removed", pg.evaluate("JOBS.length") == 3 and pg.locator(".job").count() == 3)
        # wait for all
        pg.wait_for_function("JOBS.every(j=>j.state=='done')", timeout=60000)
        check("all three finished", pg.evaluate("JOBS.map(j=>j.state)") == ["done"] * 3)
        check("never more than 4 Google requests at once", pg.evaluate("window.__maxInflight") <= 4, pg.evaluate("window.__maxInflight"))
        check("did overlap (more than 3 at once at some point)", pg.evaluate("window.__maxInflight") >= 4, pg.evaluate("window.__maxInflight"))
        ids = pg.evaluate("Object.values(window.__lib).map(x=>x.meta.id)")
        titles = sorted(pg.evaluate("Object.values(window.__lib).map(x=>x.meta.title)"))
        check("three distinct episodes saved with their own titles", len(set(ids)) == 3 and titles == ["Alpha", "Beta", "Gamma"], titles)
        check("each has captions", all(pg.evaluate("Object.values(window.__lib).map(x=>!!x.meta.caps)")))
        check("each card has a result", pg.locator(".job .dlmain").count() == 3)
        check("screen-on released at the end", pg.evaluate("window.__calls.filter(c=>c[0]=='keepAwake').pop()[1]") is False)
        check("button label back to normal", pg.inner_text("#build") == "Build the full podcast")

        # ---- settings: 1 at a time
        pg.click("#jobclear"); check("clear finished", pg.locator(".job").count() == 0)
        pg.evaluate("document.getElementById('par').value='1';document.getElementById('par').onchange()")
        for t in ["Alpha", "Beta"]:
            pg.fill("#paste", script(t, 12)); pg.click("#usepaste"); pg.click("#build"); pg.wait_for_timeout(60)
        st = pg.evaluate("JOBS.map(j=>j.state)")
        check("builds-at-once = 1 runs one", st.count("running") == 1 and st.count("queued") == 1, st)
        # cancel the running one: the waiting one starts
        pg.locator(".job").nth(0).get_by_text("Cancel").click(); pg.wait_for_timeout(1500)
        st = pg.evaluate("JOBS.map(j=>j.state)")
        check("cancel frees the slot", st[0] == "cancelled" and st[1] in ("running", "done"), st)
        pg.wait_for_function("JOBS[1].state=='done'", timeout=60000)
        check("cancelled job offers Try again", pg.locator(".job").nth(0).get_by_text("Try again").count() == 1)
        pg.locator(".job").nth(0).get_by_text("Try again").click(); pg.wait_for_function("JOBS[0].state=='done'", timeout=60000)
        check("retry completes", pg.evaluate("JOBS[0].state") == "done")
        pg.screenshot(path="/tmp/queue.png")
        print("ERRORS:", [e for e in errs]); b.close()
    print("\nFAILED: %s" % fails if fails else "\nALL PASSED"); sys.exit(1 if fails else 0)
main()
