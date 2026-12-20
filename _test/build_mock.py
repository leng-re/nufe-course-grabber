# -*- coding: utf-8 -*-
"""把用户脚本内联进一个本地模拟页，用于离线验证 录制 -> 重放 -> 判定 全链路。"""
import io
import os

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
USER_JS = os.path.join(ROOT, "南财抢课助手.user.js")
OUT = os.path.join(HERE, "mock.html")

with io.open(USER_JS, "r", encoding="utf-8") as f:
    user_js = f.read()

TEMPLATE = r"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>MOCK</title>
<style>
  html,body{background:#0b0e14;color:#cfd6e4;margin:0}
  body{font:12px/1.6 Consolas,monospace;padding:16px 16px 600px;width:520px}
  h3{font:600 14px/1.6 "Microsoft YaHei",sans-serif;color:#8fb6ff;margin:0 0 8px}
  #result{white-space:pre-wrap;background:#12161f;border:1px solid #222a3a;border-radius:8px;padding:10px;min-height:120px}
</style>
<script>
  // ---- 1. 先替换 fetch，模拟教务系统选课接口 ----
  window.__hits = 0;
  window.__calls = [];
  var MOCK_DATE = new Date().toUTCString();
  window.fetch = async function (input, init) {
    var url = (typeof input === 'string') ? input : (input && input.url) || '';
    window.__calls.push((init && init.method || 'GET') + ' ' + url);
    var hdrs = { 'date': MOCK_DATE, 'content-type': 'application/json' };
    if (/favicon/.test(url)) {
      return new Response('PNG', { status: 200, headers: hdrs });
    }
    window.__hits++;
    if (window.__hits <= 2) {
      return new Response('{"success":false,"code":-1,"msg":"人数已满"}', { status: 200, headers: hdrs });
    }
    return new Response('{"success":true,"code":0,"msg":"选课成功"}', { status: 200, headers: hdrs });
  };
</script>
</head>
<body>
<h3>南财抢课助手 · 本地模拟测试</h3>
<div class="tips">本轮选课时间：2028-03-01 08:00 开始，2028-03-05 22:00 结束。</div>
<pre id="result">running…</pre>

<script>
__USERSCRIPT__
</script>

<script>
(function () {
  var out = [];
  function P(s) { out.push(s); }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function sr() { var h = document.getElementById('nufe-grabber-host'); return h && h.shadowRoot; }
  function pad(n) { return String(n).padStart(2, '0'); }
  function dtval(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }
  function fire(el, type) { el.dispatchEvent(new Event(type, { bubbles: true })); }

  window.addEventListener('load', function () {
    (async function () {
      var G = window.__nufeGrabber;
      P('userscript loaded : ' + !!G + '  version=' + (G && G.version));
      P('host mounted      : ' + !!document.getElementById('nufe-grabber-host'));
      P('shadow root       : ' + !!sr());
      if (!G || !sr()) { P('FAIL: UI 未挂载'); finish('FAIL'); return; }

      // ---- 开录制 ----
      sr().getElementById('btnRec').click();
      await wait(30);
      P('rec.on            : ' + G.rec.on);

      // ---- 模拟页面自己发起的选课请求 ----
      await window.fetch('/student/for-std/course/select/choose', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8', 'x-requested-with': 'XMLHttpRequest' },
        body: 'teachingClassId=9527&courseKind=6&studentCode=2024001'
      });
      await wait(120);
      var it = G.cfg.items[0] || null;
      P('recorded items    : ' + G.cfg.items.length);
      P('item0 method/url  : ' + (it ? it.method + ' ' + it.url.replace(location.origin, '') : '-'));
      P('item0 headers kept: ' + (it ? JSON.stringify(it.headers) : '-'));
      P('item0 body kind   : ' + (it ? it.body.kind + ' / ' + it.body.text : '-'));
      P('item0 sample resp : ' + (it ? String(it.sample).slice(0, 60) : '-'));

      // ---- 停录制 ----
      sr().getElementById('btnRec').click();
      await wait(30);
      P('rec off           : ' + !G.rec.on);

      // ---- 判定函数 ----
      P('judge(fail)       : ' + JSON.stringify(G.judge({ status: 200, text: '{"success":false,"msg":"人数已满"}', err: '' })));
      P('judge(ok)         : ' + JSON.stringify(G.judge({ status: 200, text: '{"success":true,"msg":"选课成功"}', err: '' })));

      // ---- 校准服务器时间 ----
      var okSync = await G.syncClock();
      P('clock sync        : ' + okSync + ' offset=' + G.clock.offset + 'ms ' + G.clock.text);

      // ---- 设置开抢 ----
      await wait(1500);   // 等 autoDetectTarget 自己跑一遍
      var inp = sr().getElementById('inpTarget');
      P('auto target       : ' + JSON.stringify(inp.value));
      // 注意：input[type=datetime-local] 会把秒为 00 的值规范化成 "…T08:00"，所以只比到分钟
      var autoTargetOk = (inp.value.slice(0, 16) === '2028-03-01T08:00')
        && (new Date(G.cfg.target).getTime() === new Date(2028, 2, 1, 8, 0, 0).getTime());
      inp.value = dtval(new Date(Date.now() + 1500));
      fire(inp, 'change');
      var lead = sr().getElementById('inpLead'); lead.value = '5000'; fire(lead, 'input');
      var itv = sr().getElementById('inpInterval'); itv.value = '100'; fire(itv, 'input');
      var jit = sr().getElementById('inpJitter'); jit.value = '0'; fire(jit, 'input');
      P('cfg.lead/interval : ' + G.cfg.lead + ' / ' + G.cfg.interval);

      sr().getElementById('btnArm').click();
      P('state after arm   : ' + G.engine.state);

      for (var i = 0; i < 80; i++) {
        await wait(100);
        if (G.engine.state === 'done') break;
      }

      var e = G.engine;
      var done = G.cfg.items[0] || {};
      P('final state       : ' + e.state + '  attempts=' + e.attempts + '  mock.hits=' + window.__hits);
      P('item0 done/oks    : ' + done.done + ' / ' + done.oks);
      P('btn stop disabled : ' + sr().getElementById('btnStop').disabled);
      P('log tail          : ' + (sr().getElementById('log').innerText || '').trim().split('\n').slice(-3).join(' | '));

      var pass = (e.state === 'done' && done.done === true && done.oks === 1 && window.__hits === 3
                  && autoTargetOk);
      P('cond              : state=' + (e.state === 'done') + ' done=' + (done.done === true)
        + ' oks=' + (done.oks === 1) + ' hits=' + (window.__hits === 3)
        + ' auto=' + autoTargetOk + ' raw_hits=' + JSON.stringify(window.__hits)
        + ' raw_oks=' + JSON.stringify(done.oks));
      P('');
      P(pass ? '>>> PASS <<<' : '>>> FAIL <<<');
      finish(pass ? 'PASS' : 'FAIL');
    })().catch(function (err) {
      P('EXCEPTION: ' + (err && err.stack || err));
      finish('FAIL');
    });
  });

  function finish(tag) {
    document.getElementById('result').textContent = out.join('\n');
    document.title = 'DONE-' + tag;
  }
})();
</script>
</body>
</html>
"""

html = TEMPLATE.replace("__USERSCRIPT__", user_js)
with io.open(OUT, "w", encoding="utf-8") as f:
    f.write(html)
print("wrote", OUT, len(html), "chars")
