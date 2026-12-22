import base64, struct, math, json, http.server, threading, functools, os, sys
from playwright.sync_api import sync_playwright
WWW="/home/claude/voice-studio/www"
def wav(sec, hz):
    n=int(24000*sec); pcm=b"".join(struct.pack("<h", int(8000*math.sin(2*math.pi*hz*i/24000))) for i in range(n))
    return b"RIFF"+struct.pack("<I",36+len(pcm))+b"WAVEfmt "+struct.pack("<IHHIIHH",16,1,1,24000,48000,2,16)+b"data"+struct.pack("<I",len(pcm))+pcm
class H(http.server.SimpleHTTPRequestHandler):
    def __init__(s,*a,**k): super().__init__(*a,directory=WWW,**k)
    def log_message(s,*a): pass
srv=http.server.ThreadingHTTPServer(("127.0.0.1",8765),H); threading.Thread(target=srv.serve_forever,daemon=True).start()
MOCK="""
(function(){
 window.__loc={save:null,play:null};
 const files={}, lib={}; window.__files=files; window.__lib=lib;
 window.Android={
  libList(){return JSON.stringify(Object.values(lib).filter(x=>x.meta).map(x=>x.meta).sort((a,b)=>b.created.localeCompare(a.created)))},
  libBegin(id){lib[id]={chunks:[],meta:null};return 'OK'},
  libAppend(id,c){lib[id].chunks.push(c);return 'OK'},
  libEnd(id,m){if(window.__loc.save){window.__op='working';this._p=0;}const mm=JSON.parse(m);let n=0;lib[id].chunks.forEach(c=>n+=atob(c).length);mm.size=n;lib[id].meta=mm;return 'OK'},
  libDelete(id){delete lib[id];return 'OK'},
  libExport(id,name){files[name]=lib[id].chunks.length;return 'OK:Download/Voice Studio/'+name},
  exportBegin(n,m){files['_t_'+n]=[];return n},
  exportAppend(t,c){files['_t_'+t].push(c.length);return 'OK'},
  exportEnd(t){files[t]=files['_t_'+t].length;return 'OK:Download/Voice Studio/'+t},
  keepAwake(b){window.__awake=b},
  appVersion(){return JSON.stringify({name:'1.1',code:2})},
  updateDownload(u){window.__dl=u;this._n=0;return 'OK'},
  updateStatus(){this._n=(this._n||0)+1;return JSON.stringify(this._n<3?{state:'downloading',done:this._n*1000,total:3000,msg:''}:{state:'ready',done:3000,total:3000,msg:''})},
  updateInstall(){window.__inst=1;return 'OK'},
  locations(){return JSON.stringify(window.__loc)},
  pickFolder(k){window.__pk=k;window.__loc[k]={label:'Phone / Podcasts'};this._pick='ok'},
  pickResult(){const r=this._pick||'waiting';this._pick=null;return r},
  clearFolder(k){window.__loc[k]=null;return 'OK'},
  scanStart(){return 'OK'}, scanResult(){return JSON.stringify({state:'done',eps:window.__feps||[],msg:''})},
  libPrepare(id){window.__prep=id;this._p=0;window.__op='working';return 'OK'},
  opStatus(){ if(window.__op==='working'){this._p=(this._p||0)+1; if(this._p>2)window.__op='done'} return JSON.stringify({state:window.__op||'idle',done:1,total:3,msg:'',info:this._info||''})},
  scriptSave(n,x){(window.__scr=window.__scr||{})[n+(x.trim()[0]=='{'?'.json':'.txt')]=x;return 'OK'},
  scriptList(){return JSON.stringify(Object.keys(window.__scr||{}).map(f=>({file:f,size:1,mtime:1,where:'phone'})))},
  scriptRead(f){return 'OK:'+window.__scr[f]}, scriptDelete(f){delete window.__scr[f];return 'OK'},
  aacTest(k){window.__aac=k;window.__op='working';this._p=0;this._info='HE-AAC '+k+' kbps|'+(k*125*30);return 'OK'},
  copyText(x){window.__copied=x;return 'OK'}, shareText(){window.__shared=1}
 };
})();
"""
calls=[]
def main():
  with sync_playwright() as p:
    b=p.chromium.launch(executable_path="/usr/bin/google-chrome",args=["--no-sandbox","--autoplay-policy=no-user-gesture-required"])
    ctx=b.new_context(viewport={"width":400,"height":850}); pg=ctx.new_page(); errs=[]
    pg.on("pageerror",lambda e:errs.append(str(e))); pg.on("console",lambda m: errs.append("console:"+m.text) if m.type=="error" else None)
    ctx.add_init_script(MOCK)
    def g(route):
        u=route.request.url
        if "texttospeech" in u and "/voices" in u:
            route.fulfill(status=200,content_type="application/json",headers={"access-control-allow-origin":"*"},body=json.dumps({"voices":[{"name":"en-GB-Chirp3-HD-Leda"}]*30}))
        elif "text:synthesize" in u:
            bd=json.loads(route.request.post_data); calls.append((bd["voice"]["name"],len(bd["input"]["text"].encode())))
            hz=220 if "Leda" in bd["voice"]["name"] else 140
            route.fulfill(status=200,content_type="application/json",headers={"access-control-allow-origin":"*"},body=json.dumps({"audioContent":base64.b64encode(wav(0.2+len(bd["input"]["text"])/600,hz)).decode()}))
        else: route.continue_()
    ctx.route("**/texttospeech.googleapis.com/**",g)
    ctx.route("**/api.github.com/**",lambda r:r.fulfill(status=200,content_type="application/json",headers={"access-control-allow-origin":"*"},body=json.dumps({"tag_name":"v1.2","body":"x","assets":[{"name":"Voice_Studio.apk","size":1800000,"browser_download_url":"https://github.com/Thebadgamer98/voice-studio/releases/download/v1.2/Voice_Studio.apk"}]})))
    pg.goto("http://127.0.0.1:8765/index.html"); pg.wait_for_selector(".v")
    print("voices:",pg.locator(".v").count(),"| Emma slot:",pg.inner_text("#sE"),"| George slot:",pg.inner_text("#sG"),"| rate:",pg.inner_text("#rv"))
    print("script:",pg.inner_text("#scriptsum").replace("\n"," / "))
    pg.wait_for_selector("#updbanner:not([hidden])",timeout=8000); print("update banner:",pg.inner_text("#updbanner").split("\n")[0], "| verline:",pg.text_content("#verline"))
    pg.click("#doupd"); pg.wait_for_function("window.__inst===1",timeout=10000); print("update flow: download url ok:",pg.evaluate("window.__dl").endswith("v1.2/Voice_Studio.apk"),"install called")
    pg.click("#menubtn"); pg.click("#menu button[data-m=update]"); pg.wait_for_timeout(600); print("menu->check:",pg.is_visible("#pg-settings"),pg.inner_text("#updmsg")); pg.evaluate("vsBack()")
    # sticky build button + fold
    box=pg.evaluate("(()=>{const r=document.getElementById('build').getBoundingClientRect(),t=document.querySelector('.tabs').getBoundingClientRect();return [Math.round(r.bottom),Math.round(t.top),innerHeight]})()")
    print("build btn bottom / tabs top / viewport:",box)
    pg.evaluate("window.scrollTo(0,800)"); box2=pg.evaluate("Math.round(document.getElementById('build').getBoundingClientRect().bottom)"); print("after scroll bottom:",box2)
    pg.click("#vhead"); print("voices collapsed:",pg.evaluate("document.getElementById('vbody').hidden"),"| summary:",pg.inner_text("#vsum")); pg.click("#vhead"); print("reopened:",not pg.evaluate("document.getElementById('vbody').hidden"))
    pg.evaluate("window.scrollTo(0,0)")
    # offline audition of saved clip (no network call)
    pg.locator(".v").nth(5).get_by_role("button", name="\u25b6 Play").click(); pg.wait_for_timeout(600)
    print("clip playing:",pg.evaluate("S.audio&&S.audio.src.slice(0,22)"),"google calls so far:",len(calls))
    # no key -> build error
    pg.click("#build"); print("no-key msg:",pg.inner_text("#bmsg")[:60])
    pg.fill("#key","TESTKEY"); pg.click("#testkey"); pg.wait_for_timeout(400); print("key test:",pg.inner_text("#keymsg"))
    # upload text script
    open("/tmp/s.txt","w").write("Title: Test Ep\n# Intro\nEmma: Hello there.\nGeorge: Hi, Emma. "+("Long sentence number one. "*30)+"\n# Two\nEmma: **Bye**\n")
    pg.set_input_files("#file","/tmp/s.txt"); pg.wait_for_timeout(300); print("text upload:",pg.inner_text("#scriptmsg"),"|",pg.inner_text("#scriptsum").replace("\n"," / "))
    open("/tmp/bad.json","w").write('{"sections":[{"lines":[["X","hi"]]}]}'); pg.set_input_files("#file","/tmp/bad.json"); pg.wait_for_timeout(300); print("bad json:",pg.inner_text("#scriptmsg"))
    open("/tmp/s.json","w").write(json.dumps({"title":"JSON Ep","show":"Test Show","sections":[{"title":"a","lines":[["E","One."],["G","Two."],["G","Three."],["E","Four."],["G","Five."]]}]}))
    pg.set_input_files("#file","/tmp/s.json"); pg.wait_for_timeout(300); print("json upload:",pg.inner_text("#scriptmsg"))
    pg.click("#abtest"); pg.wait_for_selector("#out audio", timeout=60000); pg.wait_for_timeout(500)
    print("abtest rows:",pg.locator("#out audio").count(),"| aac kbps called:",pg.evaluate("window.__aac"),"|",pg.inner_text("#out").replace("\n"," / ")[:260])
    print("saved scripts:",pg.evaluate("Object.keys(window.__scr||{})"))
    pg.click("#scrbox summary"); pg.wait_for_timeout(500); print("library rows:",pg.locator(".scruse").count(),"| count label:",pg.inner_text("#scrcount"))
    pg.locator(".scruse").first.click(); pg.wait_for_timeout(200); print("load from library:",pg.inner_text("#scriptmsg"))
    n0=pg.locator(".scruse").count(); d=pg.locator(".scrdel").first; d.click(); d.click(); pg.wait_for_timeout(200); print("after delete rows:",n0,"->",pg.locator(".scruse").count())
    pg.evaluate("1")
    calls.clear()
    pg.evaluate("document.getElementById('jobclear').click()"); pg.click("#build"); pg.wait_for_selector(".dlmain",timeout=60000)
    print("build msg:",pg.inner_text("#bmsg")); print("voices used:",sorted(set(c[0] for c in calls)),"calls",len(calls),"awake now",pg.evaluate("window.__awake"))
    print("lib:",pg.evaluate("Android.libList()")[:200])
    pg.click(".dlmain"); pg.wait_for_timeout(300); print("dl mp3:",pg.inner_text("[id^=dlmsg]"))
    pg.click(".dlalt"); pg.wait_for_timeout(800); print("dl wav:",pg.inner_text("[id^=dlmsg]"))
    pg.click("#fmtseg button[data-fmt=wav]"); pg.evaluate("document.getElementById('jobclear').click()"); pg.click("#build"); pg.wait_for_selector(".dlmain",timeout=60000)
    print("wav build:",pg.inner_text("#bmsg"),"| main btn:",pg.inner_text(".dlmain"),"| alt btn:",pg.inner_text(".dlalt"),"| lib fmt:",pg.evaluate("JSON.parse(Android.libList())[0].fmt"))
    pg.click(".dlalt"); pg.wait_for_timeout(2500); print("alt mp3 save:",pg.inner_text("[id^=dlmsg]"))
    pg.click("#fmtseg button[data-fmt=mp3]")
    # long-text splitting test
    pg.evaluate("setScript(parseScript('Emma: '+('A fairly long sentence goes here. '.repeat(250)),'long.txt'),'long.txt')")
    calls.clear(); pg.evaluate("document.getElementById('jobclear').click()"); pg.click("#build"); pg.wait_for_selector(".dlmain",timeout=60000); print("split calls bytes:",[c[1] for c in calls])
    # library tab
    # menu / settings / prompt
    pg.click("#menubtn"); print("menu items:",pg.locator("#menu button").all_inner_texts())
    pg.click("#menu button[data-m=prompt]"); pg.wait_for_timeout(200)
    po=pg.input_value("#p_out"); print("prompt 2-host: chars",len(po),"| has JSON spec:",'"sections"' in po,"| words target:", "4500 words" in po or "words in total" in po)
    pg.select_option("#p_style","audiobook"); pg.select_option("#p_len","30"); pg.fill("#p_subject","The Settle-Carlisle line"); pg.wait_for_timeout(200)
    po=pg.input_value("#p_out"); print("audiobook: pres disabled",pg.evaluate("document.getElementById('p_pres').disabled"),"| single speaker:",'Use exactly one speaker' in po,"| 4500 words:", "4500 words" in po,"| subject in:", "Settle-Carlisle" in po,"| no G example:",'["G"' not in po)
    pg.click("#p_copy"); pg.wait_for_timeout(200); print("copied len:",pg.evaluate("(window.__copied||'').length"),"|",pg.inner_text("#p_msg")[:30])
    pg.click("#p_save"); pg.wait_for_timeout(400); print("save txt:",pg.inner_text("#p_msg"))
    pg.click("#menubtn"); pg.click("#menu button[data-m=settings]"); print("settings visible:",pg.is_visible("#pg-settings"),"| verline:",pg.text_content("#verline"))
    pg.click("#set_defaults"); print("defaults msg:",pg.inner_text("#setmsg"))
    pg.evaluate("window.vsBack()"); print("back -> studio:",pg.is_visible("#pg-studio"))
    # folder locations
    pg.click(".tabs button[data-pg=lib]"); pg.wait_for_selector(".ep"); print("episodes:",pg.locator(".ep").count())
    pg.click("#pickSave"); pg.wait_for_timeout(1500); print("save loc:",pg.inner_text("#locSave"),"|",pg.inner_text("#locmsg"))
    pg.evaluate("window.__feps=[{id:'epfolder1',title:'Folder Ep',show:'S',secs:120,fmt:'mp3',size:2000000,created:'2030-01-01T00:00:00Z',where:'folder'}]")
    pg.click(".tabs button[data-pg=studio]"); pg.evaluate("document.getElementById('jobclear').click()"); pg.click("#build"); pg.wait_for_selector(".dlmain",timeout=60000); print("folder build msg:",pg.inner_text("#bmsg"))
    pg.click(".tabs button[data-pg=lib]"); pg.wait_for_timeout(1500); print("lib has folder tag:",pg.locator(".tagw").count(),"| titles:",pg.locator(".ep .t").all_inner_texts()[:3])
    pg.locator(".ep").first.get_by_role("button", name="\u25b6 Play").click(); pg.wait_for_timeout(1800); print("prepare called for:",pg.evaluate("window.__prep"))
    pg.click("#clearSave"); pg.wait_for_timeout(300); print("after clear:",pg.inner_text("#locSave"))
    # serve mp3 for playback test
    mp3=pg.evaluate("(async()=>{const r=await fetch(URL.createObjectURL(S.last.audio));return (await r.arrayBuffer()).byteLength})()")
    print("last mp3 bytes:",mp3)
    ctx.route("**/lib/*.mp3",lambda r:r.fulfill(status=200,content_type="audio/mpeg",body=open("/tmp/last.mp3","rb").read()) if os.path.exists("/tmp/last.mp3") else r.fulfill(status=404))
    b64=pg.evaluate("(async()=>{const u=new Uint8Array(await S.last.audio.arrayBuffer());return bytesToB64(u)})()"); open("/tmp/last.mp3","wb").write(base64.b64decode(b64))
    pg.locator(".ep").first.get_by_role("button", name="\u25b6 Play").click(); pg.wait_for_timeout(1200)
    pg.evaluate("window.__feps=[]"); pg.click("#pickSave") if False else None
    print("player:",pg.evaluate("[lp.src.slice(-14),lp.readyState,lp.duration,!lp.paused]"))
    pg.screenshot(path="/tmp/lib.png")
    # delete
    d=pg.locator(".ep").first.get_by_text("Delete"); d.click(); d.click(); pg.wait_for_timeout(200); print("after delete:",pg.locator(".ep").count())
    pg.click(".tabs button[data-pg=studio]"); pg.evaluate("window.scrollTo(0,0)"); pg.screenshot(path="/tmp/studio.png")
    pg.reload(); pg.wait_for_selector(".v"); print("persist after reload: key",pg.input_value("#key"),"| script",pg.inner_text("#scriptsum").split("\n")[0],"| E",pg.inner_text("#sE"))
    print("ERRORS:",errs); b.close()
main()
