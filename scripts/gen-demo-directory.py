"""Generates data/demo-directory.json from MediCareX's OWN deterministic demo seed (public/index.html).
Run: python3 scripts/gen-demo-directory.py   (needs Python playwright + chromium; only for regenerating the fixture)
The output is SYNTHETIC demo data. Ages are minutes-before-now and are re-applied at request time (simulated live feed)."""
import asyncio, json, os, sys
from playwright.async_api import async_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
JS = """() => H.map(hs => {
  const D = seed(hs), geo = (typeof GEO !== 'undefined' && GEO[hs.id]) || null, cap = (typeof CAPACITY !== 'undefined' && CAPACITY[hs.id]) || null;
  const age = ts => Math.max(0, Math.round((NOW - ts) / 60000));
  const wards = {};
  ['Emergency','ICU','General Ward','Maternity'].forEach(w => {
    const b = D.beds.filter(x => x.ward === w), c = s => b.filter(x => x.status === s).length;
    wards[w] = { total: b.length, available: c('Available'), occupied: c('Occupied'), cleaning: c('Cleaning'), maintenance: c('Maintenance') };
  });
  return { id: hs.id, name: hs.name, state: hs.state, city: hs.city, area: hs.area, address: hs.addr, h24: !!hs.h24,
    lat: geo ? geo[0] : null, lng: geo ? geo[1] : null, ambulancePhone: hs.amb || null,
    mainPhone: (hs.alt && hs.alt[0] && hs.alt[0][1]) || null, publicBeds: cap && cap.beds ? cap.beds : null,
    beds: { ageMinutes: age(D.upd.beds), wards },
    doctors: { ageMinutes: age(D.upd.docs), list: D.docs.map(d => ({ specialty: d.spec, status: d.status })) },
    ambulances: { ageMinutes: age(D.upd.amb), total: D.amb.length, available: D.amb.filter(a => a.status === 'Available').length, onDuty: D.amb.filter(a => a.status === 'On Duty').length, maintenance: D.amb.filter(a => a.status === 'Maintenance').length },
    facilities: D.fac.map(f => f[0]) };
})"""
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(); pg = await b.new_page()
        await pg.goto('file://' + os.path.join(ROOT, 'public', 'index.html')); await pg.wait_for_timeout(800)
        data = await pg.evaluate(JS); await b.close()
    out = {'generatedFrom': 'public/index.html seed() - synthetic demo data', 'note': 'Ages are minutes before the request time (simulated live feed).', 'hospitals': data}
    path = os.path.join(ROOT, 'data', 'demo-directory.json')
    json.dump(out, open(path, 'w'), indent=1)
    print(len(data), 'hospitals ->', path)
asyncio.run(main())
