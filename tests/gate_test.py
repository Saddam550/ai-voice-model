import asyncio, json
from playwright.async_api import async_playwright
exec(open('/tmp/aura2test/edge_test.py').read().split('async def case')[0])
async def case(p, args, perms, label, init=None):
    b=await p.chromium.launch(args=['--no-proxy-server']+args)
    ctx=await b.new_context(permissions=perms); pg=await ctx.new_page(); errs=[]
    pg.on('pageerror',lambda e:errs.append(str(e))); await pg.route('**/*',route)
    if init: await pg.add_init_script(init)
    await pg.goto('http://127.0.0.1:8090/index.html',wait_until='domcontentloaded'); await pg.wait_for_timeout(1000)
    await pg.click('#av-call-btn'); await pg.wait_for_timeout(2500)
    r=await pg.evaluate("""()=>({panelOpen:!document.getElementById('av-panel').classList.contains('hidden'), liveActive:AuraLive.isActive(),
      toast:(document.getElementById('toast-container')||{}).innerText})""")
    print(label, json.dumps(r,ensure_ascii=False), 'errors', errs)
    if r['panelOpen']:
        await pg.wait_for_timeout(5000)
        await pg.screenshot(path='/tmp/aura2test/voiceonly_desk.png')
        vis=await pg.evaluate("""()=>['av-input','avm-input','avm-kbd','avm-bot','av-messages'].map(id=>{const e=document.getElementById(id);return id+':'+(e&&e.offsetParent!==null)})""")
        print('  visible text-chat elements:', vis)
        print('  bars moving:', await pg.evaluate("()=>[...document.querySelectorAll('.av-meter-bar')].some(b=>b.style.transform && b.style.transform!=='scaleY(0.15)')"))
    await b.close()
NOMIC="navigator.mediaDevices.enumerateDevices=async()=>[{kind:'videoinput',deviceId:'x',label:'',groupId:''}];"
async def main():
    async with async_playwright() as p:
        await case(p,['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'],['microphone'],'NO MIC DEVICE:',NOMIC)
        await case(p,['--deny-permission-prompts'],[],'MIC DENIED:   ')
        await case(p,['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--autoplay-policy=no-user-gesture-required'],['microphone'],'MIC OK:       ')
asyncio.run(main())
