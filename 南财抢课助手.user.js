// ==UserScript==
// @name         南财抢课助手
// @namespace    nufe-grabber
// @version      1.0.0
// @description  南京财经大学教务系统（jwxt.nufe.edu.cn）抢课：服务器对时、精确定时开抢、录制选课请求并循环重放、页面自动点击
// @author       -
// @match        https://jwxt.nufe.edu.cn/*
// @match        http://jwxt.nufe.edu.cn/*
// @run-at       document-start
// @grant        none
// @homepageURL  https://github.com/leng-re/nufe-course-grabber
// @supportURL   https://github.com/leng-re/nufe-course-grabber/issues
// @updateURL    https://raw.githubusercontent.com/leng-re/nufe-course-grabber/main/南财抢课助手.user.js
// @downloadURL  https://raw.githubusercontent.com/leng-re/nufe-course-grabber/main/南财抢课助手.user.js
// ==/UserScript==

/*
 * 用法概要：
 *   1. 登录教务系统 → 进入对应轮次的「选课」页面
 *   2. 点面板上的「开始录制」，手动点一次目标课程的「选课」按钮（名额满了也点，能录到请求就行）
 *   3. 停止录制，列表里会多出一条请求（不需要的取消勾选或删除）
 *   4. 填开抢时间（可点「从页面抓时间」自动填），点「定时开抢」，等它自己开火
 *
 * 说明：本脚本只在你自己已登录的浏览器里重放你自己的操作，不绕过任何服务端校验。
 */
(function () {
  'use strict';

  /* ============================================================
   * 0. 工具
   * ============================================================ */
  var VERSION = '1.0.0';
  var isTop = (function () { try { return window.top === window.self; } catch (e) { return false; } })();

  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, Math.max(0, ms)); }); };
  var pad = function (n, w) { return String(n).padStart(w || 2, '0'); };
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var shortUrl = function (u) { return String(u || '').replace(/^https?:\/\/[^/]+/i, ''); };
  var clamp = function (v, a, b) { return Math.min(b, Math.max(a, v)); };
  var fmtClock = function (ts) {
    var d = new Date(ts);
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()) + '.' + pad(d.getMilliseconds(), 3);
  };
  var fmtDT = function (ts) {
    var d = new Date(ts);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' +
      pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  };
  var dtLocalValue = function (ts) {
    var d = new Date(ts);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' +
      pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  };
  var rnd = function (j) { return (Math.random() * 2 - 1) * j; };
  var uid = function () { return Math.random().toString(36).slice(2, 9); };

  /* ============================================================
   * 1. 配置与持久化
   * ============================================================ */
  var LS_KEY = 'nufe_grabber_v1';
  var LS_REC = '__nufe_rec_on';

  var DEFAULTS = {
    target: '',            // datetime-local 字符串
    lead: 300,             // 提前多少毫秒开火
    interval: 400,         // 每次请求间隔
    jitter: 120,           // 间隔抖动
    maxAttempts: 5000,     // 总尝试上限
    okRe: '选课成功|提交成功|操作成功|报名成功|"success"\\s*:\\s*true|"code"\\s*:\\s*"?(0|200)"?|成功',
    failRe: '人数已满|已满|余量不足|无余量|已选|重复|冲突|时间未到|未开始|不在选课时间|未开放|失败|错误|异常|请勿重复',
    recordAll: false,
    autoClick: false,
    clickText: '选课',
    clickFilter: '',
    collapsed: false,
    pos: null,
    items: [],
  };

  var cfg = loadCfg();

  function loadCfg() {
    var c = {};
    for (var k in DEFAULTS) c[k] = DEFAULTS[k];
    try {
      var raw = localStorage.getItem(LS_KEY);
      if (raw) {
        var o = JSON.parse(raw);
        for (var k2 in o) {
          if (k2 === 'items' && Array.isArray(o.items)) c.items = o.items;
          else if (k2 in DEFAULTS) c[k2] = o[k2];
        }
      }
    } catch (e) { /* ignore */ }
    if (!Array.isArray(c.items)) c.items = [];
    return c;
  }

  var saveTimer = 0;
  function save() {
    if (saveTimer) return;
    saveTimer = setTimeout(function () {
      saveTimer = 0;
      try {
        var out = {};
        for (var k in cfg) out[k] = cfg[k];
        out.items = cfg.items.map(function (it) {
          return {
            id: it.id, label: it.label, method: it.method, url: it.url,
            headers: it.headers, body: it.body, enabled: it.enabled,
            hits: it.hits, oks: it.oks, last: it.last, lastStatus: it.lastStatus,
            sample: String(it.sample || '').slice(0, 800),
          };
        });
        localStorage.setItem(LS_KEY, JSON.stringify(out));
      } catch (e) { /* quota */ }
    }, 120);
  }

  /* ============================================================
   * 2. 原始网络句柄（必须在页面改动之前抓下来）
   * ============================================================ */
  var RAW = {
    fetch: (typeof window.fetch === 'function') ? window.fetch.bind(window) : null,
    open: (typeof XMLHttpRequest !== 'undefined') ? XMLHttpRequest.prototype.open : null,
    send: (typeof XMLHttpRequest !== 'undefined') ? XMLHttpRequest.prototype.send : null,
    setHeader: (typeof XMLHttpRequest !== 'undefined') ? XMLHttpRequest.prototype.setRequestHeader : null,
  };

  /* ============================================================
   * 3. 请求录制（嗅探 fetch / XHR）
   * ============================================================ */
  var rec = { on: false, count: 0 };

  function syncRecState() { try { localStorage.setItem(LS_REC, rec.on ? '1' : '0'); } catch (e) {} }
  function recStateOf() {
    if (isTop) return rec.on;
    try { return localStorage.getItem(LS_REC) === '1'; } catch (e) { return rec.on; }
  }

  function normalizeHeaders(h) {
    var out = {};
    if (!h) return out;
    try {
      if (typeof h.forEach === 'function' && typeof h.get === 'function') {
        h.forEach(function (v, k) { out[k] = v; });
      } else if (Array.isArray(h)) {
        h.forEach(function (p) { if (p && p.length === 2) out[String(p[0])] = p[1]; });
      } else {
        for (var k in h) if (h[k] != null) out[k] = h[k];
      }
    } catch (e) { /* ignore */ }
    return out;
  }

  function serializeBody(b) {
    if (b == null) return { kind: 'none' };
    try {
      if (typeof b === 'string') return { kind: 'text', text: b };
      if (typeof URLSearchParams !== 'undefined' && b instanceof URLSearchParams)
        return { kind: 'text', text: b.toString(), type: 'application/x-www-form-urlencoded' };
      if (typeof FormData !== 'undefined' && b instanceof FormData) {
        var entries = [];
        b.forEach(function (v, k) { entries.push([k, typeof v === 'string' ? v : '<file>']); });
        return { kind: 'formdata', entries: entries };
      }
      if (typeof Blob !== 'undefined' && b instanceof Blob) return { kind: 'blob', type: b.type, size: b.size };
      return { kind: 'text', text: String(b).slice(0, 20000) };
    } catch (e) {
      return { kind: 'text', text: '' };
    }
  }

  var CAND_RE = /select|choose|elective|volunteer|grab|submit|xk|xuan|course|class|round|batch/i;
  var STATIC_RE = /\.(js|css|mjs|map|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|eot)(\?|#|$)/i;

  function isCandidate(method, url) {
    if (!url) return false;
    if (STATIC_RE.test(url)) return false;
    var m = String(method || 'GET').toUpperCase();
    if (m === 'GET' || m === 'HEAD') return CAND_RE.test(url);
    if (/\/student\/static\//.test(url)) return false;
    return true;
  }

  function addCand(meta) {
    // meta: { method, url, headers, body, resp:{status,text} }
    if (!meta || !meta.url) return;
    var key = meta.method + ' ' + meta.url + ' ' + JSON.stringify(meta.body || {});
    var hit = null;
    for (var i = 0; i < cfg.items.length; i++) {
      var it = cfg.items[i];
      if (itemKey(it) === key) { hit = it; break; }
    }
    if (hit) {
      hit.hits = hit.hits || 0;
      if (meta.resp) { hit.sample = String(meta.resp.text || '').slice(0, 800); hit.lastStatus = meta.resp.status; }
      renderItems();
      return;
    }
    var item = {
      id: uid(),
      label: guessLabel(meta),
      method: String(meta.method || 'POST').toUpperCase(),
      url: meta.url,
      headers: cleanHeaders(meta.headers),
      body: meta.body || { kind: 'none' },
      enabled: true,
      hits: 0, oks: 0, last: '', lastStatus: meta.resp ? meta.resp.status : 0,
      sample: meta.resp ? String(meta.resp.text || '').slice(0, 800) : '',
    };
    cfg.items.unshift(item);
    if (cfg.items.length > 30) cfg.items.length = 30;
    rec.count++;
    save(); renderItems();
    try { paintRecInfo(); } catch (e) {}
  }

  function itemKey(it) {
    return String(it.method) + ' ' + String(it.url) + ' ' + JSON.stringify(it.body || {});
  }

  function guessLabel(meta) {
    var b = meta.body;
    if (b && b.kind === 'text' && b.text) {
      try {
        var o = JSON.parse(b.text);
        var name = findDeep(o, ['courseName', 'course_name', 'teachingClassName', 'teachingClassNames', 'name', 'courseCode', 'teachingClassId', 'teachingClassID']);
        if (name) return String(name).slice(0, 20);
      } catch (e) {
        var m = /(?:courseName|course_name|teachingClassName)=([^&]+)/.exec(b.text);
        if (m) { try { return decodeURIComponent(m[1]).slice(0, 20); } catch (e2) {} }
      }
    }
    var seg = shortUrl(meta.url).split('?')[0].split('/').filter(Boolean).pop() || '请求';
    return seg.replace(/\.(do|json|action)$/i, '').slice(0, 20);
  }

  function findDeep(o, keys, depth) {
    depth = depth || 0;
    if (!o || depth > 4) return '';
    if (typeof o !== 'object') return '';
    for (var i = 0; i < keys.length; i++) {
      if (o[keys[i]] != null && (typeof o[keys[i]] === 'string' || typeof o[keys[i]] === 'number')) return o[keys[i]];
    }
    for (var k in o) {
      if (!Object.prototype.hasOwnProperty.call(o, k)) continue;
      var r = findDeep(o[k], keys, depth + 1);
      if (r) return r;
    }
    return '';
  }

  var FORBIDDEN_HDR = /^(cookie|host|content-length|connection|accept-encoding|user-agent|referer|origin|sec-|proxy-|te$|trailer|upgrade|expect|:)/i;
  function cleanHeaders(h) {
    var out = {};
    if (!h) return out;
    for (var k in h) {
      if (!Object.prototype.hasOwnProperty.call(h, k)) continue;
      if (FORBIDDEN_HDR.test(k)) continue;
      if (h[k] == null || h[k] === '') continue;
      out[k] = String(h[k]);
    }
    return out;
  }

  /* ---- fetch 钩子 ---- */
  if (RAW.fetch) {
    window.fetch = function (input, init) {
      if (!recStateOf()) return RAW.fetch(input, init);
      var meta = null;
      try { meta = captureMeta(input, init); } catch (e) { meta = null; }
      var p = RAW.fetch(input, init);
      if (meta) {
        try {
          p.then(function (res) {
            if (!recStateOf()) return;
            try {
              res.clone().text().then(function (t) {
                meta.resp = { status: res.status, text: String(t || '').slice(0, 1500) };
                emit(meta);
              }).catch(function () { emit(meta); });
            } catch (e) { emit(meta); }
          }).catch(function () { emit(meta); });
        } catch (e) { /* ignore */ }
      }
      return p;
    };
  }

  function captureMeta(input, init) {
    var url = '', method = 'GET', headers = {}, body = null, bodyP = null;
    if (typeof input === 'string') {
      url = input;
      method = (init && init.method) || 'GET';
      headers = normalizeHeaders(init && init.headers);
      body = init ? init.body : null;
    } else if (typeof URL !== 'undefined' && input instanceof URL) {
      url = input.href;
      method = (init && init.method) || 'GET';
      headers = normalizeHeaders(init && init.headers);
      body = init ? init.body : null;
    } else if (input && typeof input === 'object' && input.url) {
      url = input.url;
      method = (init && init.method) || input.method || 'GET';
      headers = Object.assign(normalizeHeaders(input.headers), normalizeHeaders(init && init.headers));
      if (init && init.body != null) body = init.body;
      else { try { bodyP = input.clone().text(); } catch (e) { bodyP = null; } }
    }
    if (!isCandidate(method, url)) return null;
    var meta = { method: method, url: url, headers: headers, body: null, resp: null };
    if (bodyP) {
      bodyP = bodyP.then(function (t) { meta.body = { kind: 'text', text: String(t || '').slice(0, 20000) }; }).catch(function () {});
      meta.__wait = bodyP;
    } else {
      meta.body = serializeBody(body);
    }
    return meta;
  }

  function emit(meta) {
    if (!recStateOf()) return;
    if (meta.__wait) { meta.__wait.then(function () { post(meta); }); return; }
    post(meta);
  }
  function post(meta) {
    if (isTop) addCand(meta);
    else {
      try { window.top.postMessage({ __nufe: 'cand', item: meta }, '*'); } catch (e) {}
    }
  }

  /* ---- XHR 钩子 ---- */
  if (RAW.open && RAW.send) {
    XMLHttpRequest.prototype.open = function (m, u) {
      try { this.__g = { method: m, url: u, headers: {} }; } catch (e) {}
      return RAW.open.apply(this, arguments);
    };
    if (RAW.setHeader) {
      XMLHttpRequest.prototype.setRequestHeader = function (k, v) {
        try { if (this.__g) this.__g.headers[k] = v; } catch (e) {}
        return RAW.setHeader.apply(this, arguments);
      };
    }
    XMLHttpRequest.prototype.send = function (body) {
      var g = this.__g;
      if (g && recStateOf() && isCandidate(g.method, g.url)) {
        g.body = serializeBody(body);
        try {
          this.addEventListener('load', function () {
            if (!recStateOf()) return;
            var t = '';
            try { t = String(this.responseText || '').slice(0, 1500); } catch (e) {}
            post({ method: g.method, url: g.url, headers: g.headers, body: g.body, resp: { status: this.status, text: t } });
          });
        } catch (e) { /* ignore */ }
      }
      return RAW.send.apply(this, arguments);
    };
  }

  /* ---- 子框架转发的候选请求 ---- */
  if (isTop) {
    window.addEventListener('message', function (ev) {
      if (ev.origin !== location.origin) return;
      var d = ev.data;
      if (d && d.__nufe === 'cand' && d.item) addCand(d.item);
    });
  }

  /* ============================================================
   * 4. 时钟（对齐服务器时间）
   * ============================================================ */
  var clock = { offset: 0, rtt: 0, synced: false, text: '未校准' };

  function srvNow() { return Date.now() + clock.offset; }

  async function probeOnce() {
    var u = '/student/static/favicon.png?_=' + Date.now();
    var t0 = performance.now(), w0 = Date.now();
    var res = await RAW.fetch(u, { cache: 'no-store', credentials: 'include' });
    try { await res.arrayBuffer(); } catch (e) {}
    var w1 = Date.now(), t1 = performance.now();
    var d = res.headers.get('date');
    if (!d) throw new Error('服务器未返回 Date 头');
    var ms = Date.parse(d);
    if (!isFinite(ms)) throw new Error('Date 头无法解析');
    // HTTP Date 只精确到秒，取区间中点，误差约 ±0.5s
    return { offset: (ms + 500) - (w0 + w1) / 2, rtt: t1 - t0 };
  }

  async function syncClock() {
    var list = [];
    for (var i = 0; i < 3; i++) {
      try { list.push(await probeOnce()); } catch (e) { /* 继续 */ }
      await sleep(120);
    }
    if (!list.length) { clock.text = '校准失败'; paintClock(); return false; }
    list.sort(function (a, b) { return a.offset - b.offset; });
    var mid = list[Math.floor(list.length / 2)];
    clock.offset = Math.round(mid.offset);
    clock.rtt = Math.round(mid.rtt);
    clock.synced = true;
    clock.text = '偏差 ' + (clock.offset >= 0 ? '+' : '') + clock.offset + 'ms · 往返 ' + clock.rtt + 'ms';
    paintClock();
    return true;
  }

  /* ============================================================
   * 5. 重放
   * ============================================================ */
  function buildBody(item) {
    var b = item.body || { kind: 'none' };
    if (b.kind === 'none') return undefined;
    if (b.kind === 'formdata') {
      var fd = new FormData();
      (b.entries || []).forEach(function (p) { fd.append(p[0], p[1]); });
      return fd;
    }
    return b.text;
  }

  async function sendOnce(item, opts) {
    opts = opts || {};
    var headers = cleanHeaders(item.headers);
    var body = buildBody(item);
    if (item.body && item.body.kind === 'formdata') {
      delete headers['content-type']; delete headers['Content-Type'];
    }
    var method = String(item.method || 'POST').toUpperCase();
    if (method === 'GET' || method === 'HEAD') body = undefined;

    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, 8000) : 0;
    var t0 = performance.now();
    try {
      var res = await RAW.fetch(item.url, {
        method: method,
        headers: headers,
        body: body,
        credentials: 'include',
        cache: 'no-store',
        redirect: 'follow',
        signal: ctrl ? ctrl.signal : undefined,
      });
      var text = await res.text();
      return { status: res.status, text: text, cost: performance.now() - t0, err: '' };
    } catch (e) {
      var name = (e && e.name) || '';
      return {
        status: 0, text: '', cost: performance.now() - t0,
        err: name === 'AbortError' ? '请求超时(8s)' : String((e && e.message) || e),
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function extractMsg(text) {
    if (!text) return '';
    var t = String(text);
    try {
      var o = JSON.parse(t);
      var m = '';
      ['msg', 'message', 'info', 'errorMessage', 'error', 'errMsg', 'tips'].some(function (k) {
        if (o && o[k] != null && typeof o[k] !== 'object') { m = String(o[k]); return true; }
        return false;
      });
      if (!m && o && o.data && typeof o.data === 'object') {
        ['msg', 'message', 'info', 'errorMessage'].some(function (k) {
          if (o.data[k] != null && typeof o.data[k] !== 'object') { m = String(o.data[k]); return true; }
          return false;
        });
      }
      if (m) return m.slice(0, 80);
    } catch (e) { /* 非 JSON */ }
    t = t.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    return t.slice(0, 80);
  }

  function compile(re) {
    try { return re ? new RegExp(re, 'i') : null; } catch (e) { return null; }
  }

  function judge(r) {
    if (r.err) return { ok: false, msg: r.err };
    var text = r.text || '';
    var msg = extractMsg(text) || ('HTTP ' + r.status);
    if (r.status >= 500) return { ok: false, msg: 'HTTP ' + r.status + (msg ? ' ' + msg : '') };
    if (r.status >= 400) return { ok: false, msg: 'HTTP ' + r.status + (msg ? ' ' + msg : '') };
    var reFail = compile(cfg.failRe);
    if (reFail && reFail.test(text)) return { ok: false, msg: msg };
    var reOk = compile(cfg.okRe);
    if (reOk && reOk.test(text)) return { ok: true, msg: msg };
    return { ok: false, msg: msg || '未匹配成功规则' };
  }

  /* ============================================================
   * 6. 执行引擎
   * ============================================================ */
  var engine = {
    state: 'idle',   // idle | armed | running | done
    token: 0,
    attempts: 0,
    targetTs: 0,
    startedAt: 0,
  };

  function liveItems() { return cfg.items.filter(function (i) { return i.enabled; }); }

  function parseTarget() {
    if (!cfg.target) return 0;
    var t = new Date(cfg.target).getTime();
    return isFinite(t) ? t : 0;
  }

  function resetItems() {
    cfg.items.forEach(function (i) { i.done = false; i.hits = 0; i.oks = 0; i.last = ''; });
    save(); renderItems();
  }

  function arm() {
    var t = parseTarget();
    if (!t) return toast('请先设置开抢时间', 'err');
    if (!liveItems().length) return toast('抢占列表为空：请先录制一次选课请求', 'err');
    if (engine.state === 'running' || engine.state === 'armed') return toast('已经在执行中', 'err');

    resetItems();
    engine.token++;
    var token = engine.token;
    engine.attempts = 0;
    engine.targetTs = t - (Number(cfg.lead) || 0);
    engine.state = 'armed';
    paintState();
    log('已布防：' + fmtDT(t) + ' 开抢（提前 ' + (Number(cfg.lead) || 0) + 'ms，' + liveItems().length + ' 条请求）', 'ok');
    schedule(token);
  }

  function schedule(token) {
    if (token !== engine.token) return;
    var wait = engine.targetTs - srvNow();
    if (wait <= 0) return fire(token);
    if (wait > 2000) { setTimeout(function () { schedule(token); }, Math.min(1000, wait - 1000)); return; }
    if (wait > 80) { setTimeout(function () { schedule(token); }, wait - 60); return; }
    // 最后 60ms 忙等，把误差压到毫秒级
    var endLocal = engine.targetTs - clock.offset;
    var guard = 0;
    while (Date.now() < endLocal && guard++ < 5000000) { /* spin */ }
    fire(token);
  }

  function fire(token) {
    if (token !== engine.token) return;
    engine.state = 'running';
    engine.startedAt = Date.now();
    paintState();
    log('开抢！' + fmtClock(Date.now()), 'ok');
    runLoop(token).catch(function (e) { log('运行异常：' + (e && e.message), 'err'); });
  }

  async function runLoop(token) {
    var max = Math.max(1, Number(cfg.maxAttempts) || 5000);
    while (token === engine.token) {
      var batch = liveItems().filter(function (i) { return !i.done; });
      if (!batch.length) return finish(token, '全部命中 🎉');
      var sent = 0;
      for (var i = 0; i < batch.length; i++) {
        if (token !== engine.token) return;
        var it = batch[i];
        if (it.done) continue;
        if (engine.attempts >= max) return finish(token, '达到尝试上限 ' + max + ' 次');
        engine.attempts++;
        sent++;
        var r = await sendOnce(it);
        if (token !== engine.token) return;
        applyResult(it, r);
        if (cfg.interval > 0 || cfg.jitter > 0) await sleep((Number(cfg.interval) || 0) + rnd(Number(cfg.jitter) || 0));
      }
      if (!sent) return finish(token, '没有可执行的请求');
    }
  }

  function applyResult(it, r) {
    var v = judge(r);
    it.hits = (it.hits || 0) + 1;
    it.lastStatus = r.status;
    it.last = v.msg;
    if (v.ok) {
      it.oks = (it.oks || 0) + 1;
      it.done = true;
      log('✅ ' + it.label + ' 命中（' + Math.round(r.cost) + 'ms）：' + v.msg, 'ok');
      beep(); flashOk(); save(); renderItems(); paintState();
    } else {
      log('· ' + it.label + ' #' + it.hits + ' ' + (v.msg || '未匹配成功规则'), 'dim');
      if (it.hits % 5 === 0) renderItems();
    }
  }

  function finish(token, reason) {
    if (token !== engine.token) return;
    engine.state = 'done';
    paintState();
    log('■ 结束：' + reason + '（共 ' + engine.attempts + ' 次）', 'ok');
  }

  function stop(reason) {
    if (engine.state === 'idle') return;
    engine.token++;
    engine.state = 'idle';
    paintState();
    log('⏹ 已停止' + (reason ? '：' + reason : '') + '（共 ' + engine.attempts + ' 次）', 'dim');
  }

  /* ============================================================
   * 7. 页面自动点击（兜底方案）
   * ============================================================ */
  var clickTimer = 0;
  var clicked = new WeakSet();

  function startClicker() {
    if (clickTimer) return;
    clickTimer = setInterval(clickTick, 500);
  }
  function stopClicker() {
    if (clickTimer) { clearInterval(clickTimer); clickTimer = 0; }
  }
  function clickTick() {
    if (!cfg.autoClick) return;
    var want = String(cfg.clickText || '选课').trim();
    if (!want) return;
    var nodes = document.querySelectorAll('button, a, span, li, div[role="button"], input[type="button"]');
    var n = 0;
    for (var i = 0; i < nodes.length && n < 3; i++) {
      var el = nodes[i];
      if (clicked.has(el)) continue;
      var txt = (el.innerText || el.value || '').trim();
      if (!txt || txt.length > 8 || txt.indexOf(want) < 0) continue;
      if (el.disabled) continue;
      var r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      var filter = String(cfg.clickFilter || '').trim();
      if (filter) {
        var box = el.closest('tr, .el-table__row, li, .course-item, .row') || el.parentElement;
        if (!box || (box.innerText || '').indexOf(filter) < 0) continue;
      }
      clicked.add(el);
      try { el.click(); } catch (e) {}
      log('🖱 自动点击「' + txt + '」', 'dim');
      n++;
    }
  }

  /* ============================================================
   * 8. 提示音 / 视觉反馈
   * ============================================================ */
  var audioCtx = null;
  function beep() {
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      for (var i = 0; i < 3; i++) {
        var o = audioCtx.createOscillator();
        var g = audioCtx.createGain();
        o.type = 'sine';
        o.frequency.value = 880 + i * 220;
        g.gain.value = 0.08;
        o.connect(g); g.connect(audioCtx.destination);
        var t = audioCtx.currentTime + i * 0.18;
        o.start(t); o.stop(t + 0.14);
      }
    } catch (e) { /* 静默 */ }
  }
  function flashOk() {
    try { document.title = '✅抢到了 - ' + document.title.replace(/^✅抢到了 - /, ''); } catch (e) {}
    var el = S && S.panel;
    if (el) { el.classList.add('flash'); setTimeout(function () { el.classList.remove('flash'); }, 1600); }
  }

  /* ============================================================
   * 9. 从页面抓取开抢时间
   * ============================================================ */
  function scrapeTimes() {
    var out = [];
    var seen = {};
    var walk = function (root) {
      var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
      var node;
      while ((node = walker.nextNode())) {
        var t = node.nodeValue;
        if (!t || t.length < 6 || t.length > 400) continue;
        // 2026-12-18 08:00 / 2026年12月18日 08:00:00 / 2026/12/18 8:00
        var re = /(20\d{2})\s*[-\/年]\s*(\d{1,2})\s*[-\/月]\s*(\d{1,2})\s*日?\s*(\d{1,2})\s*[:：]\s*(\d{2})(?:\s*[:：]\s*(\d{2}))?/g;
        var m;
        while ((m = re.exec(t))) {
          var s = m[1] + '-' + pad(m[2]) + '-' + pad(m[3]) + 'T' + pad(m[4]) + ':' + m[5] + ':' + (m[6] || '00');
          var ms = new Date(s).getTime();
          if (!isFinite(ms)) continue;
          if (seen[s]) continue;
          seen[s] = 1;
          var ctx = t.slice(Math.max(0, m.index - 20), Math.min(t.length, m.index + 30)).replace(/\s+/g, ' ');
          var score = 0;
          if (/开始|开放|选课|抢课|轮次|起止|时间/.test(ctx)) score += 5;
          if (/选课|轮次/.test(ctx)) score += 3;
          if (ms > Date.now() - 864e5) score += 1;
          out.push({ ts: ms, ctx: ctx, score: score });
        }
      }
    };
    try { walk(document.body); } catch (e) {}
    // 也看 iframe（同源）
    try {
      var ifs = document.querySelectorAll('iframe');
      for (var i = 0; i < ifs.length; i++) {
        try { if (ifs[i].contentDocument && ifs[i].contentDocument.body) walk(ifs[i].contentDocument.body); } catch (e) {}
      }
    } catch (e) {}
    out.sort(function (a, b) { return b.score - a.score || a.ts - b.ts; });
    return out.slice(0, 6);
  }

  /**
   * 页面里出现「本轮选课时间：xxxx-xx-xx 08:00 开始」这类文字时自动填好开抢时间。
   * 只在用户还没设过时间（或设的时间已经过去）时动手，且必须命中关键词才采用。
   */
  function autoDetectTarget() {
    var cur = parseTarget();
    // 用户已经填了时间就不动（除非那个时间明显是过期没改的旧值）
    if (cur && cur > Date.now() - 60000) return false;
    var list = scrapeTimes().filter(function (x) {
      return x.ts > Date.now() && x.score >= 5;
    });
    if (!list.length) return false;
    var best = list[0];
    cfg.target = dtLocalValue(best.ts);
    if (S) { S.inpTarget.value = cfg.target; if (S.paintCd) S.paintCd(); }
    save();
    log('已自动识别开抢时间：' + fmtDT(best.ts) + '　「' + best.ctx + '」　不对请手动改', 'ok');
    return true;
  }

  /* ============================================================
   * 10. 界面
   * ============================================================ */
  var S = null;
  var logBuf = [];
  var logTimer = 0;

  function log(text, cls) {
    var last = logBuf[logBuf.length - 1];
    if (last && last.text === text && last.cls === (cls || '')) {
      last.n = (last.n || 1) + 1;
      last.t = fmtClock(Date.now()).slice(0, 8);
      if (!logTimer) logTimer = setTimeout(function () { logTimer = 0; paintLog(); }, 80);
      return;
    }
    logBuf.push({ t: fmtClock(Date.now()).slice(0, 8), text: text, cls: cls || '' });
    if (logBuf.length > 400) logBuf.splice(0, logBuf.length - 400);
    if (!logTimer) logTimer = setTimeout(function () { logTimer = 0; paintLog(); }, 80);
  }
  function paintLog() {
    if (!S) return;
    var lines = logBuf.slice(-120).map(function (l) {
      return '<div class="ln ' + l.cls + '"><span class="ts">' + l.t + '</span>' + esc(l.text) +
        (l.n > 1 ? '<span class="cnt"> ×' + l.n + '</span>' : '') + '</div>';
    });
    S.log.innerHTML = lines.join('') || '<div class="ln dim">等待操作…</div>';
    S.log.scrollTop = S.log.scrollHeight;
  }
  function toast(msg, cls) {
    log(msg, cls || 'err');
    if (S) { S.panel.classList.add('shake'); setTimeout(function () { S.panel.classList.remove('shake'); }, 320); }
  }

  function paintClock() {
    if (S) S.clockInfo.textContent = clock.text;
  }
  function paintRecInfo() {
    if (!S) return;
    S.recInfo.textContent = rec.on ? ('录制中 · 已录 ' + cfg.items.length + ' 条') : (cfg.items.length + ' 条');
    S.btnRec.textContent = rec.on ? '停止录制' : '开始录制';
    S.btnRec.classList.toggle('rec', rec.on);
  }
  function paintState() {
    if (!S) return;
    var s = engine.state;
    S.btnStop.disabled = (s === 'idle');
    S.btnArm.disabled = (s === 'armed' || s === 'running');
    S.btnNow.disabled = (s === 'running');
    S.dot.className = 'dot ' + s;
    var txt = { idle: '待命', armed: '已布防', running: '抢课中', done: '已完成' }[s] || s;
    S.stateTxt.textContent = txt;
  }

  function renderItems() {
    if (!S) return;
    var box = S.items;
    if (!cfg.items.length) {
      box.innerHTML = '<div class="empty">在选课页手动点一次「选课」，这里会出现可重放的请求</div>';
      paintRecInfo();
      return;
    }
    box.innerHTML = cfg.items.map(function (it, i) {
      var cls = 'item' + (it.enabled ? '' : ' off') + (it.done ? ' done' : '');
      var stat = it.hits ? ('已试 ' + it.hits + ' 次' + (it.oks ? ' · 成功 ' + it.oks : '')) : '未执行';
      if (it.last) stat += ' · ' + it.last;
      return '<div class="' + cls + '" data-i="' + i + '">' +
        '<label class="ck"><input type="checkbox" data-act="en"' + (it.enabled ? ' checked' : '') + '></label>' +
        '<div class="meta">' +
        '<div class="name" data-act="rename" title="点击改名">' + esc(it.label) + '</div>' +
        '<div class="url" title="' + esc(it.url) + '">' + esc(it.method) + ' ' + esc(shortUrl(it.url).split('?')[0]) + '</div>' +
        '<div class="stat">' + esc(stat) + '</div>' +
        '</div>' +
        '<div class="ops"><button data-act="test" title="现在发一次看看返回">测</button><button data-act="del" title="删除">删</button></div>' +
        '</div>';
    }).join('');
    paintRecInfo();
  }

  var MARKUP = [
    '<div class="panel" id="panel">',
    '  <div class="hd" id="hd">',
    '    <span class="dot idle" id="dot"></span>',
    '    <b>抢课助手</b><span class="ver">v' + VERSION + '</span>',
    '    <span class="state" id="stateTxt">待命</span>',
    '    <span class="sp"></span>',
    '    <button class="mini" id="btnMin" title="收起">—</button>',
    '    <button class="mini" id="btnHide" title="隐藏（右下角小圆点恢复）">×</button>',
    '  </div>',
    '  <div class="bd" id="bd">',
    '    <div class="sec">',
    '      <div class="sec-t">① 开抢时间</div>',
    '      <div class="row"><label>时间</label><input type="datetime-local" id="inpTarget" step="1"></div>',
    '      <div class="row"><label></label><button class="sm" id="btnScrape">从页面抓时间</button><button class="sm" id="btnSync">校准服务器时间</button></div>',
    '      <div class="row"><label></label><span class="hint" id="clockInfo">未校准</span></div>',
    '      <div class="cd" id="cd">--:--:--</div>',
    '      <div class="row"><label>提前</label><input type="number" id="inpLead" step="50" min="0"><span class="u">ms</span>' +
    '        <label class="inl">间隔</label><input type="number" id="inpInterval" step="50" min="0"><span class="u">ms</span></div>',
    '      <div class="row"><label>抖动</label><input type="number" id="inpJitter" step="20" min="0"><span class="u">ms</span>' +
    '        <label class="inl">上限</label><input type="number" id="inpMax" step="100" min="1"><span class="u">次</span></div>',
    '    </div>',
    '    <div class="sec">',
    '      <div class="sec-t">② 抢占请求 <span class="hint" id="recInfo">0 条</span></div>',
    '      <div class="row"><label></label><button class="sm primary" id="btnRec">开始录制</button><button class="sm" id="btnClear">清空</button></div>',
    '      <div class="items" id="items"></div>',
    '    </div>',
    '    <div class="sec">',
    '      <div class="sec-t">③ 执行</div>',
    '      <div class="row"><label></label><button class="sm go" id="btnArm">定时开抢</button><button class="sm" id="btnNow">立即抢</button><button class="sm danger" id="btnStop" disabled>停止</button></div>',
    '    </div>',
    '    <div class="log" id="log"></div>',
    '    <details class="adv">',
    '      <summary>高级设置</summary>',
    '      <div class="row"><label>成功正则</label><input class="wide" id="inpOkRe"></div>',
    '      <div class="row"><label>失败关键字</label><input class="wide" id="inpFailRe"></div>',
    '      <div class="row"><label><input type="checkbox" id="chkClick"> 自动点击</label><input class="tiny" id="inpClickText" placeholder="按钮文字"><input class="tiny" id="inpClickFilter" placeholder="课程名(可空)"></div>',
    '      <div class="row"><label><input type="checkbox" id="chkAll"> 记录所有请求</label><span class="hint">默认只记写请求和含选课字样的GET</span></div>',
    '    </details>',
    '  </div>',
    '</div>',
    '<div class="fab" id="fab" title="打开抢课助手">抢</div>',
  ].join('');

  var CSS = [
    ':host{all:initial}',
    '*{box-sizing:border-box;margin:0;padding:0}',
    '.panel{width:376px;font:12px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;color:#e8ecf3;background:#151821;border:1px solid #2a3042;border-radius:12px;box-shadow:0 14px 44px rgba(0,0,0,.6);overflow:hidden;user-select:none;transition:box-shadow .2s}',
    '.panel.flash{box-shadow:0 0 0 2px #1f9d55,0 14px 44px rgba(31,157,85,.55)}',
    '.panel.shake{animation:sk .3s}',
    '@keyframes sk{0%,100%{transform:translateX(0)}25%{transform:translateX(-4px)}75%{transform:translateX(4px)}}',
    '.hd{display:flex;align-items:center;gap:6px;padding:9px 10px;background:linear-gradient(180deg,#1e2433,#191d29);border-bottom:1px solid #262c3c;cursor:move}',
    '.hd b{font-size:12.5px;letter-spacing:.2px}',
    '.ver{font-size:10px;color:#5d6679}',
    '.state{margin-left:4px;font-size:10.5px;color:#8b93a7;background:#232936;padding:1px 6px;border-radius:8px}',
    '.sp{flex:1}',
    '.dot{width:7px;height:7px;border-radius:50%;background:#5a6275;display:inline-block;flex:none}',
    '.dot.armed{background:#e0a028;box-shadow:0 0 0 3px rgba(224,160,40,.18)}',
    '.dot.running{background:#3ddc84;box-shadow:0 0 0 3px rgba(61,220,132,.2);animation:pulse 1s infinite}',
    '.dot.done{background:#3ddc84}',
    '@keyframes pulse{0%,100%{opacity:1}50%{opacity:.35}}',
    '.mini{width:18px;height:18px;line-height:1;border:0;border-radius:5px;background:#2a3142;color:#aab2c4;cursor:pointer;font-size:12px}',
    '.mini:hover{background:#394159;color:#fff}',
    '.bd{padding:10px;max-height:min(76vh,720px);overflow-y:auto;overscroll-behavior:contain}',
    '.bd::-webkit-scrollbar{width:6px}.bd::-webkit-scrollbar-thumb{background:#333a4d;border-radius:3px}',
    '.sec{margin-bottom:10px}',
    '.sec-t{font-size:11px;color:#7c86a0;margin-bottom:6px;letter-spacing:.4px}',
    '.row{display:flex;align-items:center;gap:6px;margin-bottom:6px}',
    '.row label{flex:none;width:40px;color:#98a1b6;font-size:11.5px}',
    '.row label.inl{width:auto;margin-left:6px}',
    '.u{font-size:10.5px;color:#5d6679}',
    'input[type=datetime-local],input[type=number],input[type=text],input.wide,input.tiny{background:#0e1118;border:1px solid #2b3245;color:#dfe5f1;border-radius:6px;padding:4px 6px;font:inherit;outline:none}',
    'input:focus{border-color:#3b6fd4}',
    'input[type=datetime-local]{flex:1;min-width:0}',
    'input[type=number]{width:62px}',
    'input.tiny{width:96px}',
    'input.wide{flex:1;min-width:0}',
    'input[type=checkbox]{accent-color:#3b6fd4;width:13px;height:13px}',
    '.sm{border:1px solid #2f3749;background:#212838;color:#c7cfdd;border-radius:6px;padding:3px 9px;cursor:pointer;font:inherit;font-size:11.5px}',
    '.sm:hover{background:#2b3448;border-color:#3c465e}',
    '.sm:disabled{opacity:.4;cursor:not-allowed}',
    '.sm.primary{background:#24406e;border-color:#2f5694;color:#cfe0ff}',
    '.sm.go{background:#1f6f43;border-color:#2a8a55;color:#d6ffe8;font-weight:600}',
    '.sm.danger{background:#5a2230;border-color:#7a2c3f;color:#ffd6dd}',
    '.sm.rec{background:#7a2c3f;border-color:#a33a52;color:#ffd6dd;animation:pulse 1.4s infinite}',
    '.hint{font-size:10.5px;color:#6b7488}',
    '.cd{text-align:center;font:600 26px/1.3 ui-monospace,Consolas,monospace;color:#5f8dff;letter-spacing:1px;padding:4px 0 8px;font-variant-numeric:tabular-nums}',
    '.items{max-height:190px;overflow-y:auto;overscroll-behavior:contain}',
    '.items::-webkit-scrollbar{width:6px}.items::-webkit-scrollbar-thumb{background:#333a4d;border-radius:3px}',
    '.empty{color:#5d6679;font-size:11px;padding:8px;border:1px dashed #2c3346;border-radius:6px;text-align:center}',
    '.item{display:flex;gap:7px;align-items:flex-start;padding:6px 7px;border:1px solid #262d3d;border-radius:7px;margin-bottom:5px;background:#181c26}',
    '.item.off{opacity:.42}',
    '.item.done{border-color:#1f9d55;background:#14251c}',
    '.ck{padding-top:1px}',
    '.meta{flex:1;min-width:0}',
    '.name{font-size:12px;color:#dfe5f1;font-weight:600;cursor:text;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.url{font:10px/1.4 ui-monospace,Consolas,monospace;color:#6b7488;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.stat{font-size:10px;color:#7d8699;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.ops{display:flex;flex-direction:column;gap:3px}',
    '.ops button{width:26px;border:1px solid #2f3749;background:#212838;color:#9aa4b8;border-radius:5px;cursor:pointer;font-size:10.5px;padding:1px 0}',
    '.ops button:hover{background:#2b3448;color:#fff}',
    '.log{height:104px;overflow-y:auto;background:#0b0e14;border:1px solid #222838;border-radius:7px;padding:6px;font:10.5px/1.55 ui-monospace,Consolas,monospace;margin-bottom:8px}',
    '.log::-webkit-scrollbar{width:6px}.log::-webkit-scrollbar-thumb{background:#2c3346;border-radius:3px}',
    '.ln{color:#b9c2d4;white-space:pre-wrap;word-break:break-all}',
    '.ln .ts{color:#4e5769;margin-right:5px}',
    '.ln .cnt{color:#7a2c3f;font-weight:600}',
    '.ln.ok{color:#4ade80}', '.ln.err{color:#f87171}', '.ln.dim{color:#6b7488}',
    '.adv{border-top:1px solid #232a39;padding-top:7px}',
    '.adv summary{cursor:pointer;font-size:11px;color:#7c86a0;margin-bottom:6px;outline:none}',
    '.adv .row label{width:62px}',
    '.fab{position:fixed;right:16px;bottom:16px;width:38px;height:38px;border-radius:50%;background:linear-gradient(135deg,#3b6fd4,#1f4fa8);color:#fff;display:none;align-items:center;justify-content:center;font-size:13px;font-weight:700;cursor:pointer;box-shadow:0 6px 18px rgba(0,0,0,.5);z-index:2147483646}',
  ].join('\n');

  function mount() {
    if (!isTop) return;
    if (document.getElementById('nufe-grabber-host')) return;
    var host = document.createElement('div');
    host.id = 'nufe-grabber-host';
    var pos = cfg.pos || { left: Math.max(8, window.innerWidth - 400), top: 70 };
    // 上次的位置可能超出现在的窗口（换过显示器 / 缩放过窗口），拉回可见区域
    pos = {
      left: clamp(pos.left, 0, Math.max(0, window.innerWidth - 120)),
      top: clamp(pos.top, 0, Math.max(0, window.innerHeight - 40)),
    };
    host.style.cssText = 'all:initial;position:fixed;left:' + pos.left + 'px;top:' + pos.top + 'px;z-index:2147483647;';
    (document.body || document.documentElement).appendChild(host);

    var root = host.attachShadow({ mode: 'open' });
    var style = document.createElement('style');
    style.textContent = CSS;
    root.appendChild(style);

    var wrap = document.createElement('div');
    wrap.innerHTML = MARKUP;
    while (wrap.firstChild) root.appendChild(wrap.firstChild);

    var S0 = {
      host: host,
      panel: root.getElementById('panel'),
      dot: root.getElementById('dot'),
      stateTxt: root.getElementById('stateTxt'),
      bd: root.getElementById('bd'),
      cd: root.getElementById('cd'),
      clockInfo: root.getElementById('clockInfo'),
      recInfo: root.getElementById('recInfo'),
      items: root.getElementById('items'),
      log: root.getElementById('log'),
      fab: root.getElementById('fab'),
      inpTarget: root.getElementById('inpTarget'),
      inpLead: root.getElementById('inpLead'),
      inpInterval: root.getElementById('inpInterval'),
      inpJitter: root.getElementById('inpJitter'),
      inpMax: root.getElementById('inpMax'),
      inpOkRe: root.getElementById('inpOkRe'),
      inpFailRe: root.getElementById('inpFailRe'),
      inpClickText: root.getElementById('inpClickText'),
      inpClickFilter: root.getElementById('inpClickFilter'),
      chkClick: root.getElementById('chkClick'),
      chkAll: root.getElementById('chkAll'),
      btnRec: root.getElementById('btnRec'),
      btnClear: root.getElementById('btnClear'),
      btnScrape: root.getElementById('btnScrape'),
      btnSync: root.getElementById('btnSync'),
      btnArm: root.getElementById('btnArm'),
      btnNow: root.getElementById('btnNow'),
      btnStop: root.getElementById('btnStop'),
      btnMin: root.getElementById('btnMin'),
      btnHide: root.getElementById('btnHide'),
      hd: root.getElementById('hd'),
    };
    S = S0;

    /* --- 回填 --- */
    S0.inpTarget.value = cfg.target || '';
    S0.inpLead.value = cfg.lead;
    S0.inpInterval.value = cfg.interval;
    S0.inpJitter.value = cfg.jitter;
    S0.inpMax.value = cfg.maxAttempts;
    S0.inpOkRe.value = cfg.okRe;
    S0.inpFailRe.value = cfg.failRe;
    S0.inpClickText.value = cfg.clickText;
    S0.inpClickFilter.value = cfg.clickFilter;
    S0.chkClick.checked = !!cfg.autoClick;
    S0.chkAll.checked = !!cfg.recordAll;
    if (cfg.collapsed) S0.bd.style.display = 'none';

    renderItems();
    paintState();
    paintClock();
    paintRecInfo();
    paintLog();

    /* --- 绑定 --- */
    S0.inpTarget.addEventListener('change', function () { cfg.target = S0.inpTarget.value; save(); paintCd(); });
    S0.inpLead.addEventListener('input', function () { cfg.lead = clamp(Number(S0.inpLead.value) || 0, 0, 60000); });
    S0.inpInterval.addEventListener('input', function () { cfg.interval = clamp(Number(S0.inpInterval.value) || 0, 0, 10000); });
    S0.inpJitter.addEventListener('input', function () { cfg.jitter = clamp(Number(S0.inpJitter.value) || 0, 0, 5000); });
    S0.inpMax.addEventListener('input', function () { cfg.maxAttempts = clamp(Number(S0.inpMax.value) || 1, 1, 100000); });
    S0.inpOkRe.addEventListener('change', function () { cfg.okRe = S0.inpOkRe.value; save(); });
    S0.inpFailRe.addEventListener('change', function () { cfg.failRe = S0.inpFailRe.value; save(); });
    S0.inpClickText.addEventListener('input', function () { cfg.clickText = S0.inpClickText.value; save(); });
    S0.inpClickFilter.addEventListener('input', function () { cfg.clickFilter = S0.inpClickFilter.value; save(); });
    S0.chkClick.addEventListener('change', function () {
      cfg.autoClick = S0.chkClick.checked; save();
      if (cfg.autoClick) { startClicker(); log('已开启页面自动点击（文字「' + cfg.clickText + '」）', 'dim'); }
      else stopClicker();
    });
    S0.chkAll.addEventListener('change', function () { cfg.recordAll = S0.chkAll.checked; save(); });

    S0.btnRec.addEventListener('click', function () {
      rec.on = !rec.on;
      syncRecState();
      paintRecInfo();
      if (rec.on) {
        log('● 录制中：现在去页面上手动点一次「选课」（名额满了也没关系）', 'ok');
      } else {
        log('○ 录制结束，共 ' + cfg.items.length + ' 条候选请求', 'dim');
      }
    });

    S0.btnClear.addEventListener('click', function () {
      if (!cfg.items.length) return;
      if (!confirm('清空抢占列表？')) return;
      cfg.items.length = 0; save(); renderItems();
      log('已清空抢占列表', 'dim');
    });

    S0.btnSync.addEventListener('click', async function () {
      S0.btnSync.disabled = true;
      log('正在校准服务器时间…', 'dim');
      var ok = await syncClock();
      S0.btnSync.disabled = false;
      log(ok ? ('✔ ' + clock.text) : '✘ 校准失败（可能被网关拦截），将使用本机时间', ok ? 'ok' : 'err');
    });

    S0.btnScrape.addEventListener('click', function () {
      var list = scrapeTimes();
      if (!list.length) return toast('页面上没找到像时间的内容，请手动填写');
      var msg = list.map(function (x, i) { return (i + 1) + '. ' + fmtDT(x.ts) + '  「' + x.ctx + '」'; }).join('\n');
      var pick = prompt('找到以下时间，输入序号采用（1-' + list.length + '）：\n\n' + msg, '1');
      var n = parseInt(pick, 10);
      if (!n || n < 1 || n > list.length) return;
      var ts = list[n - 1].ts;
      cfg.target = dtLocalValue(ts);
      S0.inpTarget.value = cfg.target;
      save(); paintCd();
      log('开抢时间已设为 ' + fmtDT(ts), 'ok');
    });

    S0.btnArm.addEventListener('click', function () {
      if (!clock.synced) syncClock().then(function () { arm(); });
      else arm();
    });

    S0.btnNow.addEventListener('click', function () {
      if (!liveItems().length) return toast('抢占列表为空');
      resetItems();
      engine.token++;
      engine.attempts = 0;
      fire(engine.token);
    });

    S0.btnStop.addEventListener('click', function () { stop('手动'); });

    S0.items.addEventListener('change', function (e) {
      var t = e.target;
      if (!t || t.getAttribute('data-act') !== 'en') return;
      var row = t.closest('.item');
      var i = Number(row.getAttribute('data-i'));
      if (cfg.items[i]) { cfg.items[i].enabled = t.checked; save(); renderItems(); }
    });

    S0.items.addEventListener('click', async function (e) {
      var t = e.target;
      if (!t || !t.getAttribute) return;
      var act = t.getAttribute('data-act');
      if (!act) return;
      var row = t.closest('.item');
      var i = Number(row.getAttribute('data-i'));
      var it = cfg.items[i];
      if (!it) return;

      if (act === 'del') {
        cfg.items.splice(i, 1); save(); renderItems(); return;
      }
      if (act === 'rename') {
        var name = prompt('给这条请求起个名字：', it.label);
        if (name) { it.label = name.slice(0, 24); save(); renderItems(); }
        return;
      }
      if (act === 'test') {
        log('测试发送：' + it.label + ' …', 'dim');
        var r = await sendOnce(it);
        it.lastStatus = r.status;
        var v = judge(r);
        it.last = v.msg;
        it.sample = String(r.text || '').slice(0, 800);
        save(); renderItems();
        log((v.ok ? '✅ 看起来能成：' : '✘ ') + 'HTTP ' + r.status + ' · ' + Math.round(r.cost) + 'ms · ' + v.msg, v.ok ? 'ok' : 'err');
        log('返回片段：' + String(r.text || '').replace(/\s+/g, ' ').slice(0, 240), 'dim');
      }
    });

    S0.btnMin.addEventListener('click', function () {
      var hidden = S0.bd.style.display === 'none';
      S0.bd.style.display = hidden ? '' : 'none';
      cfg.collapsed = !hidden; save();
      S0.btnMin.textContent = hidden ? '—' : '+';
    });
    if (cfg.collapsed) S0.btnMin.textContent = '+';

    S0.btnHide.addEventListener('click', function () {
      S0.panel.style.display = 'none';
      S0.fab.style.display = 'flex';
    });
    S0.fab.addEventListener('click', function () {
      S0.fab.style.display = 'none';
      S0.panel.style.display = '';
    });

    /* --- 拖动 --- */
    (function drag() {
      var sx = 0, sy = 0, ox = 0, oy = 0, on = false;
      S0.hd.addEventListener('mousedown', function (e) {
        if (e.target.closest('.mini')) return;
        on = true; sx = e.clientX; sy = e.clientY;
        ox = parseFloat(host.style.left) || 0;
        oy = parseFloat(host.style.top) || 0;
        e.preventDefault();
      });
      window.addEventListener('mousemove', function (e) {
        if (!on) return;
        var nxp = clamp(ox + e.clientX - sx, 0, window.innerWidth - 120);
        var nyp = clamp(oy + e.clientY - sy, 0, window.innerHeight - 40);
        host.style.left = nxp + 'px';
        host.style.top = nyp + 'px';
      });
      window.addEventListener('mouseup', function () {
        if (!on) return;
        on = false;
        cfg.pos = { left: parseFloat(host.style.left) || 0, top: parseFloat(host.style.top) || 0 };
        save();
      });
    })();

    /* --- 倒计时 --- */
    function paintCd() {
      var t = parseTarget();
      if (!t) { S0.cd.textContent = '--:--:--'; S0.cd.style.color = '#5f8dff'; return; }
      var diff = t - srvNow();
      if (diff > 0) {
        var s = Math.floor(diff / 1000);
        var h = Math.floor(s / 3600); s -= h * 3600;
        var m = Math.floor(s / 60); s -= m * 60;
        var ms = diff % 1000;
        S0.cd.textContent = (h ? pad(h) + ':' : '') + pad(m) + ':' + pad(s) + '.' + String(ms).padStart(3, '0');
        S0.cd.style.color = diff < 60000 ? '#f0a020' : '#5f8dff';
      } else {
        S0.cd.textContent = engine.state === 'running' ? '运行中 · ' + engine.attempts + ' 次' : '时间已过';
        S0.cd.style.color = engine.state === 'running' ? '#3ddc84' : '#7a2c3f';
      }
    }
    S.paintCd = paintCd;
    setInterval(function () { if (S) { paintCd(); if (engine.state === 'running') S.stateTxt.textContent = '抢课中 ' + engine.attempts; } }, 100);

    window.addEventListener('beforeunload', function (e) {
      if (engine.state === 'armed' || engine.state === 'running') {
        e.preventDefault();
        e.returnValue = '抢课进行中，确定离开？';
        return e.returnValue;
      }
    });
  }

  /* ============================================================
   * 11. 启动
   * ============================================================ */
  function boot() {
    if (isTop) {
      mount();
      // 恢复时若之前勾了自动点击
      if (cfg.autoClick) startClicker();
      // 页面里写了「本轮选课时间 08:00 开始」这类文字时，自动把开抢时间填好
      setTimeout(autoDetectTarget, 1200);
      setTimeout(autoDetectTarget, 4000);
    }
    // 子框架里也跑点击器（有的教务系统把选课页塞在 iframe 里）
    if (!isTop && cfg.autoClick) startClicker();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }

  // 暴露给控制台，方便排查 / 手动调用
  try {
    window.__nufeGrabber = {
      version: VERSION,
      cfg: cfg,
      engine: engine,
      clock: clock,
      rec: rec,
      arm: arm,
      stop: stop,
      syncClock: syncClock,
      sendOnce: sendOnce,
      judge: judge,
      scrapeTimes: scrapeTimes,
      renderItems: renderItems,
      addCand: addCand,
      setTarget: function (str) { cfg.target = str; if (S) S.inpTarget.value = str; save(); },
    };
  } catch (e) { /* ignore */ }
})();
