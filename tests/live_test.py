# Browser integration test of AURA 2.0 against the MOCK Live server (NOT real Gemini).
import asyncio, json, sys
from playwright.async_api import async_playwright
CSS = open('/tmp/tw/out.css').read()
LUC = open('/tmp/tw/node_modules/lucide/dist/umd/lucide.min.js').read()
TW = "(function(){var s=document.createElement('style');s.textContent=" + json.dumps(CSS) + ";document.head.appendChild(s);window.tailwind={};})();"
BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8090'
MOBILE = '--mobile' in sys.argv

async def route(r):
    u = r.request.url
    if 'cdn.tailwindcss.com' in u: return await r.fulfill(body=TW, content_type='application/javascript')
    if 'unpkg.com/lucide' in u: return await r.fulfill(body=LUC, content_type='application/javascript')
    if u.startswith('http://127.0.0.1'): return await r.continue_()
    return await r.abort()

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--no-proxy-server', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'])
        vp = {'width': 390, 'height': 844} if MOBILE else {'width': 1366, 'height': 860}
        ctx = await b.new_context(viewport=vp, permissions=['microphone'], is_mobile=MOBILE, has_touch=MOBILE)
        pg = await ctx.new_page()
        errs, cons = [], []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.on('console', lambda m: cons.append(m.text) if 'AURA' in m.text else None)
        await pg.route('**/*', route)
        await pg.goto(BASE + '/index.html?auradebug=1', wait_until='domcontentloaded')
        await pg.wait_for_timeout(1200)
        # seed memory so the greeting context includes a name (as a returning visitor would have)
        await pg.evaluate("""()=>{ window.__states=[]; let last='';
          setInterval(()=>{ if(!window.AuraLive) return; const s=AuraLive._debug().state; if(s!==last){last=s; window.__states.push(s);} },20); }""")
        await pg.click('#av-call-btn')
        shots = 0
        for i in range(160):
            await pg.wait_for_timeout(250)
            st = await pg.evaluate("()=>window.AuraLive?AuraLive._debug():null")
            if i == 14:
                await pg.screenshot(path='/tmp/aura2test/live_%s_1.png' % ('mob' if MOBILE else 'desk'))
            if i == 40:
                await pg.screenshot(path='/tmp/aura2test/live_%s_2.png' % ('mob' if MOBILE else 'desk'))
            if not await pg.evaluate("()=>AuraLive.isActive()") and i > 20:
                break
        res = await pg.evaluate("""()=>({
          states: window.__states, debug: AuraLive._debug(), view: state.view, cart: state.cart, promo: state.promoCode,
          pay: state.paymentMethod, orderModalId: (document.getElementById('order-modal-id')||{}).textContent,
          panelHidden: document.getElementById('av-panel').classList.contains('hidden'),
          mem: JSON.parse(localStorage.getItem('aura_voice_memory_v1')||'{}'),
          badge: (document.querySelector('.av-mode-badge')||{}).textContent })""")
        chat = res['mem'].get('chats', [{}])[0].get('messages', []) if res['mem'].get('chats') else []
        print('STATES SEEN:', res['states'])
        print('DEBUG:', res['debug'])
        print('VIEW:', res['view'], '| CART:', res['cart'], '| PROMO:', res['promo'], '| PAY:', res['pay'])
        print('ORDER MODAL ID:', res['orderModalId'], '| PANEL CLOSED AFTER end_call:', res['panelHidden'], '| BADGE:', res['badge'])
        prof = res['mem'].get('profile', {})
        print('MEMORY PROFILE:', {k: prof.get(k) for k in ['name', 'liveLang', 'budget', 'prefs', 'contact', 'locale']})
        print('CHAT LOG:')
        for m in chat: print('   ', m['role'], ':', m['text'][:100])
        print('PAGE ERRORS:', errs)
        print('CONSOLE (AURA):', [c[:160] for c in cons][:40])
        await b.close()

asyncio.run(main())
