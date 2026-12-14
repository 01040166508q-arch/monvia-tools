"""사업자 정보 푸터 로컬 렌더 확인 (입장 전 화면 · 운세 창)

    python3 scripts/footer-shot.py [outdir]

client/ 를 127.0.0.1 로 잠깐 서빙하고 playwright chromium 으로 캡처한다.
(서버 API·웹소켓이 없어 '실시간 연결 끊김' 배지만 뜬다 — 푸터와 무관)
"""
import functools
import http.server
import os
import sys
import threading

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CLIENT = os.path.join(ROOT, 'client')
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, 'shots')
os.makedirs(OUT, exist_ok=True)

Handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=CLIENT)
Handler.log_message = lambda *a, **k: None
httpd = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
PORT = httpd.server_address[1]
threading.Thread(target=httpd.serve_forever, daemon=True).start()
URL = 'http://127.0.0.1:%d/' % PORT

MEASURE = """() => {
  const f = document.getElementById('unseBizFooterTop');
  const p = document.getElementById('unseBizFooterPanel');
  const load = document.getElementById('loading');
  const hint = document.querySelector('#loading .hint');
  const btn = document.getElementById('enterBtn');
  const r = el => { if (!el) return null; const b = el.getBoundingClientRect();
    return {t: Math.round(b.top), b: Math.round(b.bottom), l: Math.round(b.left), r: Math.round(b.right), h: Math.round(b.height)}; };
  const overlap = (a, c) => !!(a && c && a.t < c.b && c.t < a.b && a.l < c.r && c.l < a.r);
  const fb = r(f), hb = r(hint), eb = r(btn), lb = r(p);
  return {
    viewport: [innerWidth, innerHeight],
    tallClass: !!load && load.classList.contains('unseBizTall'),
    loadingScroll: load ? [load.scrollHeight, load.clientHeight, Math.round(load.getBoundingClientRect().bottom)] : null,
    footerTop: fb, hint: hb, enterBtn: eb,
    footerText: f ? f.innerText.replace(/\\s+/g, ' ').trim() : null,
    overlapHint: overlap(fb, hb), overlapEnter: overlap(fb, eb),
    panelFooterRect: lb, panelFooterText: p ? p.innerText.replace(/\\s+/g, ' ').trim() : null
  };
}"""

SHOTS = [(390, 844, 'mobile390'), (1440, 900, 'desktop1440'), (360, 640, 'small360'), (412, 915, 'mobile412')]

with sync_playwright() as pw:
    browser = pw.chromium.launch()
    for lang in ('ko', 'en'):
        for (w, h, name) in SHOTS:
            ctx = browser.new_context(viewport={'width': w, 'height': h}, device_scale_factor=2,
                                      locale='ko-KR' if lang == 'ko' else 'en-US')
            page = ctx.new_page()
            page.goto(URL, wait_until='load')
            # 실제 서버는 HTML 응답에 이 스크립트를 주입한다 — 로컬 정적 서버에서는 직접 붙인다
            page.add_script_tag(url='/network-payment.js')
            page.evaluate("document.documentElement.lang = %r" % lang)
            page.wait_for_timeout(1600)
            page.screenshot(path=os.path.join(OUT, 'entry-%s-%s.png' % (lang, name)))
            d = page.evaluate(MEASURE)
            print('== entry %s %s ==' % (lang, name))
            for k in ('viewport', 'tallClass', 'loadingScroll', 'footerTop', 'hint',
                      'overlapHint', 'overlapEnter', 'footerText'):
                print('  ', k, ':', d[k])
            # 운세 창 열기
            page.evaluate("document.getElementById('loading').classList.add('gone');"
                          "document.getElementById('fortunePanel').classList.add('open');")
            page.wait_for_timeout(700)
            page.screenshot(path=os.path.join(OUT, 'fortune-%s-%s.png' % (lang, name)))
            d2 = page.evaluate(MEASURE)
            print('== fortune %s %s ==' % (lang, name))
            for k in ('panelFooterRect', 'panelFooterText'):
                print('  ', k, ':', d2[k])
            ctx.close()
    browser.close()
httpd.shutdown()
print('saved to', OUT)
