"""Browser end-to-end test for the AI Smart Care Finder (synthetic demo data). Usage: python3 scripts/e2e-care.py [base_url] [out_dir]"""
import asyncio, sys, json
from playwright.async_api import async_playwright
BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:3111/'
OUT = (sys.argv[2] if len(sys.argv) > 2 else 'docs/screenshots') + '/'
NOIDA = {'latitude': 28.5708, 'longitude': 77.3261}
res = []
def check(name, ok, extra=''):
    res.append((name, bool(ok))); print(('PASS ' if ok else 'FAIL ') + name + (' :: ' + str(extra) if extra and not ok else ''))

async def guest(pg):
    await pg.goto(BASE); await pg.click('#guest'); await pg.wait_for_selector('#intro:not([hidden])')

async def open_care(pg, via='#cf-entry-intro'):
    await pg.click(via); await pg.wait_for_selector('#care:not([hidden]) .cf-card')

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        errs = []
        # ---------- patient: accident scenario ----------
        ctx = await b.new_context(viewport={'width': 1280, 'height': 900}, geolocation=NOIDA, permissions=['geolocation'])
        pg = await ctx.new_page(); pg.on('pageerror', lambda e: errs.append(str(e)))
        await guest(pg); await open_care(pg)
        check('entry inside existing intro screen, no new site', await pg.evaluate("location.pathname") == '/')
        check('10 condition cards', await pg.locator('.cf-card').count() == 10)
        check('demo + emergency banners visible', await pg.locator('.cf-demo').count() == 1 and await pg.locator('.cf-emerg a[href="tel:112"]').count() >= 1)
        await pg.click('[data-cond=accident]')                                   # 1 patient selects Accident
        await pg.click('#cf-geo'); await pg.wait_for_function("document.getElementById('cf-locmsg').textContent.includes('device location')")
        await pg.click('#cf-search'); await pg.wait_for_selector('.cf-hosp')      # 2 finds hospitals
        n = await pg.locator('.cf-hosp').count()
        check('hospital cards returned', n >= 3, n)
        txt = await pg.inner_text('.cf-list')
        check('cards show emergency bed + specialist + facility + updated + explanation', all(s in txt for s in ['Emergency', 'Emergency Medicine', 'Last updated', 'Strong match']))
        check('ICU status shown as preferred resource for accident', 'ICU' in txt)
        check('distance and map present', await pg.locator('.cf-map svg .pt').count() >= 3 and 'km' in txt)
        check('summary labelled rule-based (no key)', 'rule-based' in await pg.inner_text('.cf-sum'))
        await pg.screenshot(path=OUT + 'care_1_results.png', full_page=True)
        hid = await pg.locator('.cf-hosp').first.get_attribute('data-hid')
        await pg.click(f'[data-select="{hid}"]'); await pg.wait_for_selector('#cf-detail')   # 4 select
        check('details panel + question', 'Would you like to request a bed at this hospital?' in await pg.inner_text('#cf-detail'))
        opts = await pg.inner_text('.cf-opts')
        check('options: Emergency/ICU/General/Contact/Ambulance', all(s in opts for s in ['Emergency Bed', 'ICU Bed', 'General Bed', 'Contact Hospital', 'Ambulance']))
        await pg.screenshot(path=OUT + 'care_2_detail.png', full_page=True)
        await pg.click('[data-bed=emergency]'); await pg.wait_for_selector('#cf-form')
        await pg.fill('#cf-form input[name=note]', 'Two people, road accident')
        await pg.click('#cf-send'); await pg.wait_for_selector('#cf-sent')        # 5 request
        sent = await pg.inner_text('#cf-sent'); check('request sent, states nothing reserved', 'only a request' in sent and 'REQ-' in sent)
        reqid = (await pg.inner_text('#cf-mine .mono')).strip()
        check('patient sees pending status', await pg.locator('#cf-mine [data-status=pending]').count() == 1)
        await pg.screenshot(path=OUT + 'care_3_requested.png', full_page=True)
        # ---------- staff (separate browser) ----------
        sctx = await b.new_context(viewport={'width': 1280, 'height': 900})
        sp = await sctx.new_page(); sp.on('pageerror', lambda e: errs.append(str(e)))
        await sp.goto(BASE)
        await sp.fill('#lname', 'Staff Demo'); await sp.fill('#lmobile', '9876543210'); await sp.fill('#lgmail', 'abcdef@gmail.com')
        await sp.click('#staffbtn'); await sp.fill('#lcode', '482916'); await sp.click('#lsubtxt'); await sp.wait_for_timeout(600)
        await sp.evaluate(f"setHospital('{hid}'); show('dash')"); await sp.wait_for_timeout(500)
        await sp.click('#tabs button:has-text("Bed Requests")')
        await sp.wait_for_selector(f'[data-req="{reqid}"]', timeout=8000)           # 6 staff receives
        check('staff dashboard shows the request', True)
        check('staff sees patient note + reported availability', 'Two people' in await sp.inner_text(f'[data-req="{reqid}"]') and 'Availability shown to the patient' in await sp.inner_text(f'[data-req="{reqid}"]'))
        await sp.screenshot(path=OUT + 'care_4_staff.png')
        await sp.click(f'[data-req="{reqid}"] [data-decide=accepted]')             # 7 staff accepts
        await sp.wait_for_selector(f'[data-req="{reqid}"] [data-status=accepted]', timeout=8000)
        check('staff accepted', True)
        # ---------- patient sees updated status ----------
        await pg.wait_for_selector(f'[data-req="{reqid}"] [data-status=accepted]', timeout=15000)   # 8 patient sees
        mine = await pg.inner_text('#cf-mine')
        check('patient sees accepted but NOT confirmed admission', 'not a confirmed admission' in mine)
        await pg.screenshot(path=OUT + 'care_5_accepted.png', full_page=True)
        # rejected path
        await pg.click(f'[data-select="{hid}"]'); await pg.click('[data-bed=icu]'); await pg.click('#cf-send'); await pg.wait_for_selector('#cf-sent')
        req2 = (await pg.inner_text('#cf-mine .cf-req:first-of-type .mono')).strip()
        await sp.wait_for_selector(f'[data-req="{req2}"] [data-decide=rejected]', timeout=10000)
        await sp.fill(f'[data-req="{req2}"] .cf-note', 'ICU full now'); await sp.click(f'[data-req="{req2}"] [data-decide=rejected]')
        await pg.wait_for_selector(f'[data-req="{req2}"] [data-status=rejected]', timeout=15000)
        check('rejected status + staff note visible to patient', 'ICU full now' in await pg.inner_text('#cf-mine'))
        # staff cannot be a patient / patient cannot use staff API
        code = await pg.evaluate("fetch('/api/care/staff/requests',{headers:{authorization:'Bearer '+CF.tok}}).then(r=>r.status)")
        check('patient token blocked from staff API (403)', code == 403, code)
        # ---------- edge: location denied ----------
        dctx = await b.new_context(viewport={'width': 390, 'height': 800})
        dp = await dctx.new_page(); dp.on('pageerror', lambda e: errs.append(str(e)))
        await dp.add_init_script("navigator.geolocation.getCurrentPosition=(ok,err)=>err({code:1,message:'denied'})")
        await guest(dp); await open_care(dp)
        await dp.click('[data-cond=heart]'); await dp.click('#cf-geo')
        await dp.wait_for_function("document.getElementById('cf-locmsg').textContent.includes('denied')")
        check('location denied: message + manual fallback', await dp.locator('#cf-state').count() == 1)
        await dp.select_option('#cf-state', 'Uttar Pradesh'); await dp.select_option('#cf-city', 'Noida')
        await dp.click('#cf-search'); await dp.wait_for_selector('.cf-hosp')
        check('manual city search works on mobile', await dp.locator('.cf-hosp').count() >= 1)
        ov = await dp.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")
        check('mobile: no horizontal overflow', ov)
        await dp.screenshot(path=OUT + 'care_6_mobile.png', full_page=False)
        # ---------- edge: no suitable hospital (stub API) ----------
        npg = await (await b.new_context(viewport={'width': 1000, 'height': 800})).new_page()
        await npg.route('**/api/care/search', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'condition': {'key': 'accident', 'bedOptions': []}, 'emergency': True, 'evaluated': 72, 'matched': 0, 'excludedCount': 72, 'noSuitable': True, 'excludedReasons': [{'reason': 'Emergency bed: none reported available', 'count': 72}], 'results': [], 'warnings': [], 'generatedAt': '2026-01-01T00:00:00Z', 'summary': 'None.', 'summaryAi': {'used': False}, 'locationSource': 'none'})))
        await guest(npg); await open_care(npg); await npg.click('[data-cond=accident]'); await npg.click('#cf-search'); await npg.wait_for_selector('#cf-none')
        check('no suitable hospital: clear message + 112', 'No suitable hospital' in await npg.inner_text('#cf-none') and await npg.locator('.cf-emerg a[href="tel:112"]').count() >= 1)
        # ---------- edge: server error state ----------
        epg = await (await b.new_context()).new_page()
        await epg.route('**/api/care/search', lambda r: r.fulfill(status=500, content_type='application/json', body='{"error":{"code":"internal","message":"Something went wrong. Please try again."}}'))
        await guest(epg); await open_care(epg); await epg.click('[data-cond=general]'); await epg.click('#cf-search'); await epg.wait_for_selector('.aix-banner.b-bad')
        check('server error shown, page still usable', await epg.locator('.cf-card').count() == 10)
        # ---------- existing modules still reachable ----------
        await sp.click('#tabs button:has-text("Beds & Admissions")'); await sp.wait_for_timeout(300)
        check('existing Beds tab still renders', await sp.locator('#tabbody table').count() >= 1)
        await sp.click('#tabs button:has-text("AI Smart Care Finder")'); await sp.wait_for_selector('.cf-card')
        check('Care Finder also available as dashboard tab', await sp.locator('.cf-card').count() == 10)
        check('no page errors', not errs, errs)
        await b.close()
    bad = [n for n, ok in res if not ok]
    print(f'\n{len(res) - len(bad)}/{len(res)} checks passed'); sys.exit(1 if bad else 0)
asyncio.run(main())
