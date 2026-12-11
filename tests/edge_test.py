import asyncio, json
from playwright.async_api import async_playwright
exec(open('/tmp/aura2test/live_test.py').read().split('async def main')[0].split("BASE =")[0])
async def route(r):
    u=r.request.url
    if 'cdn.tailwindcss.com' in u: return await r.fulfill(body=TW, content_type='application/javascript')
    if 'unpkg.com/lucide' in u: return await r.fulfill(body=LUC, content_type='application/javascript')
    if u.startswith('http://127.0.0.1'): return await r.continue_()
    return await r.abort()
async def case(p, base, args, perms, label):
    b=await p.chromium.launch(args=['--no-proxy-server']+args)
    ctx=await b.new_context(permissions=perms); pg=await ctx.new_page(); errs=[]
    pg.on('pageerror',lambda e:errs.append(str(e))); await pg.route('**/*',route)
    await pg.goto(base+'/index.html',wait_until='domcontentloaded'); await pg.wait_for_timeout(1000)
    await pg.click('#av-call-btn'); await pg.wait_for_timeout(4000)
    r=await pg.evaluate("""()=>({badge:document.querySelector('.av-mode-badge').textContent, live:AuraLive._debug(), active:AuraLive.isActive(),
      msgs:[...document.querySelectorAll('#av-messages .av-msg')].map(e=>e.textContent.trim().slice(0,140))})""")
    print('=====',label); print(json.dumps(r,ensure_ascii=False,indent=0)); print('errors',errs)
    if label.startswith('FALLBACK'):
        await pg.fill('#av-input','show me the keyboard'); await pg.press('#av-input','Enter'); await pg.wait_for_timeout(1500)
        print('fallback after typing -> view', await pg.evaluate('state.view'), 'product', await pg.evaluate('state.activeProductId'))
    if label.startswith('MIC'):
        await pg.fill('#av-input','ekta keyboard dekhan'); await pg.press('#av-input','Enter'); await pg.wait_for_timeout(800)
        print('typed while mic denied -> state', await pg.evaluate('AuraLive._debug().state'))
    await b.close()
async def main():
    async with async_playwright() as p:
        await case(p,'http://127.0.0.1:8091',['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'],['microphone'],'FALLBACK (server has no GEMINI key)')
        await case(p,'http://127.0.0.1:8090',['--deny-permission-prompts'],[],'MIC DENIED (mock live)')
asyncio.run(main())
