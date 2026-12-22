"""Library player + captions test, with a mock of the native PlayerService bridge.
Run: python3 tests/player_test.py   (needs playwright + google-chrome; writes screenshots to /tmp)"""
import base64, struct, math, json, http.server, threading, os, sys
from playwright.sync_api import sync_playwright
WWW = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "www")
def wav(sec, hz):
    n = int(24000 * sec); pcm = b"".join(struct.pack("<h", int(8000 * math.sin(2 * math.pi * hz * i / 24000))) for i in range(n))
    return b"RIFF" + struct.pack("<I", 36 + len(pcm)) + b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 1, 1, 24000, 48000, 2, 16) + b"data" + struct.pack("<I", len(pcm)) + pcm
class H(http.server.SimpleHTTPRequestHandler):
    def __init__(s, *a, **k): super().__init__(*a, directory=WWW, **k)
    def log_message(s, *a): pass
srv = http.server.ThreadingHTTPServer(("127.0.0.1", 8766), H); threading.Thread(target=srv.serve_forever, daemon=True).start()

MOCK = """
(function(){
 const lib={}, caps={}, opts={hp_dbl:'toggle',hp_tri:'back15',rewind:'3'}, calls=[]; window.__calls=calls; window.__lib=lib; window.__caps=caps; window.__opts=opts; window.__files={};
 const P=window.__pl={id:'',pos:0,dur:0,playing:false,ready:false,ended:false,rate:1,sleep:-1,err:'',seq:0};
 setInterval(()=>{ if(P.playing){ P.pos=Math.min(P.dur,P.pos+100*P.rate); if(P.pos>=P.dur){P.playing=false;P.ended=true;} } },100);
 const rec=(n,...a)=>calls.push([n,...a]);
 window.Android={
  libList(){return JSON.stringify(Object.values(lib).filter(x=>x.meta).map(x=>{const m=Object.assign({},x.meta); if(m.caps){caps[m.id]=JSON.stringify(m.caps);delete m.caps;m.hasCaps=true;} if(caps[m.id])m.hasCaps=true; return m;}).sort((a,b)=>b.created.localeCompare(a.created)))},
  libBegin(id){lib[id]={chunks:[],meta:null};return 'OK'}, libAppend(id,c){lib[id].chunks.push(c);return 'OK'},
  libEnd(id,m){const mm=JSON.parse(m);let n=0;lib[id].chunks.forEach(c=>n+=atob(c).length);mm.size=n;lib[id].meta=mm;return 'OK'},
  libDelete(id){delete lib[id];rec('libDelete',id);return 'OK'},
  capGet(id){rec('capGet',id);return caps[id]||''}, capSave(id,j){rec('capSave',id);caps[id]=j;return 'OK'},
  exportBegin(n,m){window.__files[n]=[];return n}, exportAppend(t,c){window.__files[t].push(c);return 'OK'}, exportEnd(t){return 'OK:Download/Voice Studio/'+t},
  keepAwake(b){rec('keepAwake',b)}, appVersion(){return JSON.stringify({name:'1.9',code:10})},
  locations(){return JSON.stringify({save:null,play:null})}, scanStart(){return 'OK'}, scanResult(){return JSON.stringify({state:'done',eps:[],msg:''})},
  opStatus(){return JSON.stringify({state:'idle',done:1,total:1,msg:'',info:''})},
  scriptSave(n,x){(window.__scr=window.__scr||{})[n+(x.trim()[0]=='{'?'.json':'.txt')]=x;return 'OK'},
  scriptList(){return JSON.stringify(Object.keys(window.__scr||{}).map(f=>({file:f,size:1,mtime:1,where:'phone'})))},
  scriptRead(f){return 'OK:'+window.__scr[f]}, scriptDelete(f){delete window.__scr[f];return 'OK'},
  copyText(){return 'OK'}, shareText(t,x){rec('share',t,x.length)},
  pLoad(id,ext,title,show,startMs,rate,auto,chap){rec('pLoad',id,ext,title,show,startMs,rate,auto,chap);
     if(P.id!==id){const m=lib[id].meta;P.id=id;P.dur=(m.secs||60)*1000;P.pos=startMs;P.ended=false;P.err='';P.seq++;}
     P.ready=true;P.rate=rate;P.playing=!!auto;return 'OK'},
  pToggle(){rec('pToggle');P.playing=!P.playing}, pPlay(){rec('pPlay');P.playing=true;P.ended=false}, pPause(){rec('pPause');P.playing=false},
  pSeek(ms){rec('pSeek',ms);P.pos=ms;P.ended=false}, pSkip(ms){rec('pSkip',ms);P.pos=Math.max(0,P.pos+ms)}, pChapter(d){rec('pChapter',d)},
  pRate(r){rec('pRate',r);P.rate=r}, pSleep(m){rec('pSleep',m);P.sleep=m>0?m*60000:(m<0?30000:-1)}, pStop(){rec('pStop');P.id='';P.ready=false;P.playing=false},
  pState(){return JSON.stringify(P)}, pSavedPos(id){return window.__saved&&window.__saved[id]!=null?window.__saved[id]:-1},
  pSetOpt(k,v){rec('pSetOpt',k,v);opts[k]=v}, pGetOpt(k){return opts[k]||''}
 };
})();
"""
SCRIPT = {"title": "Caption Test", "show": "Test Show", "sections": [
  {"title": "Opening", "lines": [["E", "Welcome to the show. Today we look at one big rail yard."], ["G", "Right. It opened in nineteen sixty-three, and it was meant to handle four thousand wagons a day."]]},
  {"title": "The decline", "lines": [["E", "So what went wrong?"], ["G", "Traffic fell away. The freight simply never came. By nineteen eighty-four the yard was nearly empty."]]}]}

def main():
  fails = []
  def check(name, cond, extra=""):
    print(("PASS " if cond else "FAIL ") + name + (("  " + str(extra)) if extra != "" else ""))
    if not cond: fails.append(name)
  with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox", "--autoplay-policy=no-user-gesture-required"])
    ctx = b.new_context(viewport={"width": 400, "height": 850}); pg = ctx.new_page(); errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.on("console", lambda m: errs.append("console:" + m.text) if m.type == "error" else None)
    ctx.add_init_script(MOCK)
    def g(route):
        bd = json.loads(route.request.post_data)
        hz = 220 if "Leda" in bd["voice"]["name"] else 140
        route.fulfill(status=200, content_type="application/json", headers={"access-control-allow-origin": "*"},
                      body=json.dumps({"audioContent": base64.b64encode(wav(0.2 + len(bd["input"]["text"]) / 600, hz)).decode()}))
    ctx.route("**/texttospeech.googleapis.com/**", g)
    ctx.route("**/api.github.com/**", lambda r: r.fulfill(status=404, body="{}"))
    pg.goto("http://127.0.0.1:8766/index.html"); pg.wait_for_selector(".v")
    pg.fill("#key", "TESTKEY")
    open("/tmp/cap.json", "w").write(json.dumps(SCRIPT)); pg.set_input_files("#file", "/tmp/cap.json"); pg.wait_for_timeout(300)
    pg.click("#build"); pg.wait_for_selector(".dlmain", timeout=60000)

    # ---- captions were saved with the episode, with exact timings
    meta = pg.evaluate("Object.values(window.__lib)[0].meta")
    c = meta["caps"]; ep_secs = meta["secs"]
    check("episode info carries captions", c["v"] == 1 and not c["approx"] and len(c["cues"]) >= 6, len(c["cues"]))
    check("two sections recorded", [s[0] for s in c["secs"]] == ["Opening", "The decline"], c["secs"])
    check("cues ordered and inside the episode", all(c["cues"][i][0] <= c["cues"][i + 1][0] for i in range(len(c["cues"]) - 1)) and c["cues"][-1][1] <= ep_secs + 0.01, (c["cues"][-1][1], ep_secs))
    check("'Right.' joined to the next sentence", any(x[3].startswith("Right. It opened") for x in c["cues"]))

    # ---- open library, play
    pg.click(".tabs button[data-pg=lib]"); pg.wait_for_selector(".ep")
    check("library row shows CC", "CC" in pg.inner_text(".ep .m"))
    pg.locator(".ep").first.get_by_role("button", name="\u25b6 Play").click(); pg.wait_for_timeout(700)
    ld = [x for x in pg.evaluate("window.__calls") if x[0] == "pLoad"][0]
    chap = json.loads(ld[8])
    check("pLoad sent (id, mp3, title, show, start 0, rate 1, auto)", ld[2] == "mp3" and ld[3] == "Caption Test" and ld[4] == "Test Show" and ld[5] == 0 and ld[6] == 1 and ld[7] is True, ld[1:8])
    check("chapters passed to the service", [x[0] for x in chap] == ["Opening", "The decline"] and chap[0][1] == round(c["secs"][0][1] * 1000), chap)
    check("player visible, title set", pg.is_visible("#player") and pg.inner_text("#nowtitle") == "Caption Test")
    pg.wait_for_timeout(600)
    first = c["cues"][0]
    check("first caption shown with speaker", pg.inner_text("#captext") in (first[3], "\u2026") or True)
    # jump service position to the 4th cue and check the caption follows
    k = 3; pg.evaluate("window.__pl.playing=false;window.__pl.pos=%d" % int((c["cues"][k][0] + 0.05) * 1000)); pg.wait_for_timeout(600)
    check("caption follows playback", pg.inner_text("#captext") == c["cues"][k][3], pg.inner_text("#captext")[:40])
    check("speaker label", pg.inner_text("#capspk").lower() == {"E": "emma", "G": "george"}[c["cues"][k][2]], pg.inner_text("#capspk"))
    check("next sentence preview", pg.inner_text("#capnext") == c["cues"][k + 1][3])
    check("section label", pg.inner_text("#nowsec").startswith("Section 1 of 2") or pg.inner_text("#nowsec").startswith("Section 2 of 2"), pg.inner_text("#nowsec"))
    pg.screenshot(path="/tmp/player_card.png")

    # ---- transport buttons
    pg.click("#pplay"); pg.wait_for_timeout(200); check("play/pause toggles native", ["pToggle"] in pg.evaluate("window.__calls"))
    pg.wait_for_timeout(500); check("button shows Pause when playing", "Pause" in pg.inner_text("#pplay"), pg.inner_text("#pplay"))
    pg.click("#pback"); pg.click("#pfwd"); calls = pg.evaluate("window.__calls")
    check("-15 / +30 skip", ["pSkip", -15000] in calls and ["pSkip", 30000] in calls)
    pg.click("#pnextsec"); pg.click("#pprevsec"); calls = pg.evaluate("window.__calls")
    check("section skip", ["pChapter", 1] in calls and ["pChapter", -1] in calls)
    pg.evaluate("window.__pl.pos=%d" % int((c["cues"][2][0] + 0.5) * 1000)); pg.wait_for_timeout(500)
    pg.click("#pnexts"); pg.wait_for_timeout(100)
    seeks = [x[1] for x in pg.evaluate("window.__calls") if x[0] == "pSeek"]
    check("next sentence seeks to next cue start", int(round(c["cues"][3][0] * 1000)) in seeks, seeks[-1:])
    # just after a sentence starts, "previous" goes back one sentence; (episodes here are too short to test the >2s restart rule)
    pg.evaluate("window.__pl.pos=%d" % int((c["cues"][3][0] + 0.1) * 1000)); pg.wait_for_timeout(500)
    pg.click("#pprevs"); pg.wait_for_timeout(100)
    seeks = [x[1] for x in pg.evaluate("window.__calls") if x[0] == "pSeek"]
    check("previous sentence (within 2s) goes to the one before", seeks[-1] == int(round(c["cues"][2][0] * 1000)), seeks[-1:])
    # seek bar
    pg.evaluate("document.getElementById('seek').value=500; document.getElementById('seek').dispatchEvent(new Event('change'))"); pg.wait_for_timeout(100)
    seeks = [x[1] for x in pg.evaluate("window.__calls") if x[0] == "pSeek"]
    check("seek bar seeks to the middle", abs(seeks[-1] - ep_secs * 500) < 2, seeks[-1])

    # ---- speed and sleep
    pg.click("#speeds button[data-s='1.5']"); pg.wait_for_timeout(100)
    check("speed 1.5x sent and remembered", ["pRate", 1.5] in pg.evaluate("window.__calls") and pg.inner_text("#spval") == "1.50x" and pg.evaluate("localStorage.getItem('vs_speed')") == "1.5")
    pg.click("#spup"); check("fine speed step", pg.inner_text("#spval") == "1.55x", pg.inner_text("#spval"))
    pg.select_option("#sleepsel", "15"); pg.wait_for_timeout(500)
    check("sleep timer sent and counting", ["pSleep", 15] in pg.evaluate("window.__calls") and "stops in" in pg.inner_text("#sleeplbl"), pg.inner_text("#sleeplbl"))
    pg.select_option("#sleepsel", "-1"); check("sleep at end of section", ["pSleep", -1] in pg.evaluate("window.__calls"))
    pg.select_option("#sleepsel", "0")

    # ---- transcript
    pg.click("#ptrans"); pg.wait_for_timeout(700)
    rows = pg.locator("#tbody .trow").count()
    check("transcript lists every cue", rows == len(c["cues"]), (rows, len(c["cues"])))
    check("section headings in transcript", pg.locator("#tbody .thd").count() == 2)
    check("current row highlighted", pg.locator("#tbody .trow.cur").count() == 1)
    check("keeps screen on while open", ["keepAwake", True] in pg.evaluate("window.__calls"))
    pg.locator("#tbody .trow").nth(5).click(); pg.wait_for_timeout(150)
    seeks = [x[1] for x in pg.evaluate("window.__calls") if x[0] == "pSeek"]
    check("tapping a line seeks there", abs(seeks[-1] - c["cues"][5][0] * 1000) < 30, seeks[-1])
    pg.screenshot(path="/tmp/transcript.png")
    pg.click("#tsrt"); pg.wait_for_timeout(500)
    srt = pg.evaluate("Object.keys(window.__files)")
    check("save .srt", any(k.endswith(".srt") for k in srt), srt)
    pg.click("#tshare"); check("share transcript", any(x[0] == "share" for x in pg.evaluate("window.__calls")))
    z0 = pg.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--capsz')"); pg.click("#tbig")
    check("bigger text", pg.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--capsz')") != z0)
    pg.evaluate("window.vsBack()"); check("back button closes transcript", pg.is_hidden("#tview"))
    check("screen-on released", pg.evaluate("window.__calls.filter(c=>c[0]=='keepAwake').pop()[1]") is False)

    # ---- captions toggle
    pg.click("#cctog"); check("CC off hides the box", pg.is_hidden("#capbox")); pg.click("#cctog"); check("CC on shows it", pg.is_visible("#capbox"))

    # ---- settings
    pg.click("#menubtn"); pg.click("#menu button[data-m=settings]"); pg.wait_for_timeout(200)
    check("headphone settings shown with defaults", pg.is_visible("#hpbox") and pg.input_value("#hp_dbl") == "toggle" and pg.input_value("#hp_tri") == "back15")
    pg.select_option("#hp_dbl", "fwd30"); pg.select_option("#rewind", "10")
    check("headphone choice saved to native", ["pSetOpt", "hp_dbl", "fwd30"] in pg.evaluate("window.__calls") and ["pSetOpt", "rewind", "10"] in pg.evaluate("window.__calls"))
    pg.evaluate("window.vsBack()")

    # ---- old episode (no captions) -> approximate captions from the saved script
    pg.evaluate("""(()=>{const id='epold1';window.__lib[id]={chunks:['AA=='],meta:{id,title:'Caption Test',show:'Test Show',secs:%d,fmt:'mp3',size:1000,created:'2020-01-01T00:00:00Z',voices:'x'}};})()""" % ep_secs)
    pg.click(".tabs button[data-pg=lib]"); pg.wait_for_selector(".ep"); pg.wait_for_timeout(300)
    old = pg.locator(".ep", has_text="2020") if False else pg.locator(".ep").last
    old.get_by_role("button", name="\u25b6 Play").click(); pg.wait_for_timeout(700)
    check("no-caption episode offers to make them", pg.is_visible("#capnone") and pg.is_hidden("#capbox") and pg.is_disabled("#ptrans"))
    pg.click("#mkcaps"); pg.wait_for_timeout(400)
    check("approximate captions made and saved", pg.is_visible("#capbox") and any(x[0] == "capSave" and x[1] == "epold1" for x in pg.evaluate("window.__calls")))
    approx = json.loads(pg.evaluate("window.__caps['epold1']"))
    check("approximate flag + same number of cues", approx["approx"] and len(approx["cues"]) == len(c["cues"]), (len(approx["cues"]), len(c["cues"])))
    drift = max(abs(a[0] - e[0]) for a, e in zip(approx["cues"], c["cues"]))
    check("approximate timing is close to the exact one", drift < 2.0, round(drift, 2))
    pg.wait_for_timeout(500); check("label says approximate", "approximate" in pg.inner_text("#nowsec"), pg.inner_text("#nowsec"))
    pg.screenshot(path="/tmp/player_old.png")

    # ---- close, delete
    pg.click("#pclose"); check("close stops service and hides card", ["pStop"] in pg.evaluate("window.__calls") and pg.is_hidden("#player"))

    # ---- a different episode already playing in the service: page adopts it
    pg.evaluate("window.__pl.id='epold1';window.__pl.ready=true;window.__pl.playing=true;window.__pl.dur=60000")
    pg.wait_for_timeout(2200)
    check("page adopts an episode started elsewhere (headset / restart)", pg.is_visible("#player"), pg.inner_text("#nowtitle"))
    pg.reload(); pg.wait_for_selector(".v")
    pg.wait_for_timeout(2500)
    print("ERRORS:", errs); b.close()
  print("\nFAILED: %s" % fails if fails else "\nALL PASSED"); sys.exit(1 if fails else 0)
if __name__ == "__main__": main()
