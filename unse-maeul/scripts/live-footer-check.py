"""배포된 운세마을에서 사업자 정보 푸터 확인 (라이브)

    python3 scripts/live-footer-check.py [outdir]

새 브라우저 세션(저장된 입장 상태 없음)으로 열어 입장 전 화면을 본다.
"""
import os
import sys

from playwright.sync_api import sync_playwright

URL = 'https://unse-maeul.01040166508q.workers.dev/'
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, 'shots')
os.makedirs(OUT, exist_ok=True)

with sync_playwright() as pw:
    browser = pw.chromium.launch()
    for (w, h, name) in [(1440, 900, 'live-desktop1440'), (390, 844, 'live-mobile390')]:
        ctx = browser.new_context(viewport={'width': w, 'height': h}, device_scale_factor=2, locale='ko-KR')
        page = ctx.new_page()
        page.goto(URL, wait_until='load')
        page.wait_for_timeout(4000)
        page.screenshot(path=os.path.join(OUT, name + '.png'))
        d = page.evaluate("""() => {
          const f = document.getElementById('unseBizFooterTop');
          const load = document.getElementById('loading');
          const r = el => el ? (b => ({t: Math.round(b.top), b: Math.round(b.bottom), h: Math.round(b.height)}))(el.getBoundingClientRect()) : null;
          return {
            title: document.title,
            footerExists: !!f,
            footerRect: r(f),
            viewport: [innerWidth, innerHeight],
            footerText: f ? f.innerText.replace(/\\s+/g, ' ').trim() : null,
            loadingVisible: !!load && !load.classList.contains('gone')
          };
        }""")
        print('==', name, '==')
        for k, v in d.items():
            print('  ', k, ':', v)
        ctx.close()
    browser.close()
print('saved to', OUT)
