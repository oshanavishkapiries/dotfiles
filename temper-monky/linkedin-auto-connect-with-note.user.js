// ==UserScript==
// @name         LinkedIn Human-like Auto Connect (with note)
// @namespace    local.linkedin.autoconnect
// @version      1.0.0
// @description  Sends connection requests from LinkedIn people-search results with a short note, using human-like delays, mouse movement and typing. Daily cap built in.
// @match        https://www.linkedin.com/search/results/people/*
// @grant        GM_getValue
// @grant        GM_setValue
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  /* ================= CONFIG ================= */
  const CFG = {
    dailyLimit: 20,            // keep low; LinkedIn throttles heavy use (hard cap below)
    hardCap: 30,
    useNote: true,             // you have Premium (unlimited notes)
    // {first} is replaced with the person's first name. One template is picked at random.
    notes: [
      'Hi {first}, I came across your profile and would love to connect and learn from your work.',
      'Hi {first}, I am a software engineer and startup founder. Would be great to connect!',
      'Hello {first}, your background caught my eye. Looking forward to connecting.',
    ],
    betweenInvites: [25000, 70000],   // ms pause between invites
    longBreakEvery: [6, 10],          // after N invites take a long break
    longBreak: [120000, 300000],      // ms
    readPause: [900, 2600],           // ms "looking at the card" before clicking
    typeDelay: [55, 190],             // ms per character
    skipChance: 0.12,                 // randomly skip some people, like a human would
  };

  /* ================= HELPERS ================= */
  const rnd = (a, b) => a + Math.random() * (b - a);
  const rint = (a, b) => Math.floor(rnd(a, b + 1));
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const wait = ([a, b]) => sleep(rnd(a, b));
  const today = () => new Date().toISOString().slice(0, 10);

  let running = false;
  let stopFlag = false;

  const store = {
    count() { const d = GM_getValue('day', ''); return d === today() ? GM_getValue('count', 0) : 0; },
    inc() { if (GM_getValue('day', '') !== today()) { GM_setValue('day', today()); GM_setValue('count', 0); } GM_setValue('count', GM_getValue('count', 0) + 1); },
  };

  /* ================= FAKE CURSOR + MOUSE ================= */
  const cursor = document.createElement('div');
  Object.assign(cursor.style, {
    position: 'fixed', width: '14px', height: '14px', borderRadius: '50%',
    background: 'rgba(220,40,40,.75)', border: '2px solid #fff', zIndex: 2147483647,
    pointerEvents: 'none', left: '0px', top: '0px', display: 'none', transition: 'none',
  });
  document.body.appendChild(cursor);
  let mx = rnd(200, 600), my = rnd(200, 500);

  function fire(el, type, x, y, extra = {}) {
    const o = { bubbles: true, cancelable: true, clientX: x, clientY: y, screenX: x, screenY: y, button: 0, ...extra };
    const isPointer = type.startsWith('pointer');
    el.dispatchEvent(isPointer ? new PointerEvent(type, { ...o, pointerId: 1, pointerType: 'mouse', isPrimary: true }) : new MouseEvent(type, o));
  }

  // cubic Bezier path with jitter and ease-in-out speed, overshoot sometimes
  async function moveTo(x, y) {
    cursor.style.display = 'block';
    const sx = mx, sy = my;
    const dist = Math.hypot(x - sx, y - sy);
    const steps = Math.max(18, Math.min(70, Math.round(dist / 9)));
    const c1 = { x: sx + (x - sx) * rnd(.2, .4) + rnd(-80, 80), y: sy + (y - sy) * rnd(.1, .4) + rnd(-80, 80) };
    const c2 = { x: sx + (x - sx) * rnd(.6, .85) + rnd(-50, 50), y: sy + (y - sy) * rnd(.6, .9) + rnd(-50, 50) };
    for (let i = 1; i <= steps; i++) {
      let t = i / steps;
      t = t < .5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; // ease in-out
      const u = 1 - t;
      const px = u*u*u*sx + 3*u*u*t*c1.x + 3*u*t*t*c2.x + t*t*t*x + rnd(-1, 1);
      const py = u*u*u*sy + 3*u*u*t*c1.y + 3*u*t*t*c2.y + t*t*t*y + rnd(-1, 1);
      mx = px; my = py;
      cursor.style.left = px - 7 + 'px'; cursor.style.top = py - 7 + 'px';
      const target = document.elementFromPoint(px, py);
      if (target) { fire(target, 'pointermove', px, py); fire(target, 'mousemove', px, py); }
      await sleep(rnd(6, 22));
    }
  }

  async function humanClick(el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    await sleep(rnd(500, 1100));
    const r = el.getBoundingClientRect();
    const x = r.left + r.width * rnd(.25, .75);
    const y = r.top + r.height * rnd(.3, .7);
    await moveTo(x, y);
    await sleep(rnd(120, 450)); // hover
    const t = document.elementFromPoint(x, y) || el;
    fire(t, 'pointerover', x, y); fire(t, 'mouseover', x, y);
    fire(t, 'pointerdown', x, y); fire(t, 'mousedown', x, y);
    await sleep(rnd(40, 130));
    fire(t, 'pointerup', x, y); fire(t, 'mouseup', x, y);
    fire(t, 'click', x, y);
  }

  async function idleWander() { // random mouse drift while "reading"
    await moveTo(clamp(mx + rnd(-200, 200), 20, innerWidth - 20), clamp(my + rnd(-150, 150), 80, innerHeight - 20));
  }
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  async function humanScroll(px) {
    const sc = document.querySelector('main') || document.scrollingElement; // LinkedIn scrolls <main>, not window
    const steps = rint(5, 10);
    for (let i = 0; i < steps; i++) { sc.scrollBy({ top: px / steps, behavior: 'smooth' }); await sleep(rnd(60, 180)); }
  }

  /* ================= TYPING (contenteditable) ================= */
  async function humanType(box, text) {
    box.focus();
    for (const ch of text) {
      document.execCommand('insertText', false, ch);
      let d = rnd(...CFG.typeDelay);
      if (',.!?'.includes(ch)) d += rnd(150, 400);
      if (Math.random() < .04) d += rnd(300, 900); // brief hesitation
      await sleep(d);
    }
  }

  /* ================= LINKEDIN SELECTORS ================= */
  // Class names are hashed and change; use aria-labels / text instead.
  const connectLinks = () => [...document.querySelectorAll('a[aria-label^="Invite "][aria-label$=" to connect"]')];
  const dlg = () => document.querySelector('dialog[data-testid="dialog"][open], dialog[data-testid="dialog"]');
  const nameOf = a => a.getAttribute('aria-label').replace(/^Invite\s+/, '').replace(/\s+to connect$/, '').trim();
  const firstName = n => n.replace(/^(Dr\.?|Prof\.?|Mr\.?|Ms\.?|Mrs\.?|Eng\.?)\s+/i, '').split(/\s+/)[0];
  const byText = (root, sel, re) => [...root.querySelectorAll(sel)].find(e => re.test(e.innerText.trim()));
  const limitHit = () => /weekly invitation limit|reached the weekly|invitation limit|unusual activity|verify you.re a human/i.test(document.body.innerText.slice(0, 100000)) && !!dlg();

  async function waitFor(fn, timeout = 6000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) { const v = fn(); if (v) return v; await sleep(150); }
    return null;
  }

  async function closeDialog() {
    const d = dlg();
    const x = d && d.querySelector('button[aria-label="Dismiss"]');
    if (x) { await humanClick(x); await sleep(600); }
  }

  /* ================= MAIN INVITE FLOW ================= */
  async function inviteOne(link) {
    const name = nameOf(link);
    log(`Looking at ${name}…`);
    link.scrollIntoView({ behavior: 'smooth', block: 'center' });
    await wait(CFG.readPause);
    if (Math.random() < .5) await idleWander();

    await humanClick(link);
    const d = await waitFor(() => dlg() && dlg().innerText.includes('Add a note to your invitation') && dlg());
    if (!d) { log(`No dialog for ${name}, skipping`); await closeDialog(); return 'skipped'; }
    await wait([600, 1400]);

    if (CFG.useNote) {
      const addNote = byText(d, 'a,button', /^Add a note$/i);
      if (addNote) {
        await humanClick(addNote);
        const box = await waitFor(() => dlg() && dlg().querySelector('[role="textbox"][contenteditable="true"], [role="textbox"]'));
        if (box) {
          await wait([500, 1200]);
          const tpl = CFG.notes[rint(0, CFG.notes.length - 1)];
          const msg = tpl.replace('{first}', firstName(name)).slice(0, 290);
          await humanClick(box);
          await humanType(box, msg);
          await wait([700, 1800]);
          const send = await waitFor(() => { const b = byText(dlg(), 'button', /^Send$/i); return b && !b.disabled && b; });
          if (send) { await humanClick(send); }
          else { log('Send disabled, aborting this one'); await closeDialog(); return 'skipped'; }
        } else { await closeDialog(); return 'skipped'; }
      } else {
        const sendNo = byText(d, 'button', /^Send without a note$/i);
        if (!sendNo) { await closeDialog(); return 'skipped'; }
        await humanClick(sendNo);
      }
    } else {
      const sendNo = byText(d, 'button', /^Send( without a note)?$/i);
      if (!sendNo) { await closeDialog(); return 'skipped'; }
      await humanClick(sendNo);
    }

    await sleep(1500);
    if (limitHit()) { log('LinkedIn limit / verification detected. Stopping.'); return 'limit'; }
    // success if the link turned into Pending or vanished
    store.inc();
    log(`Sent to ${name} (${store.count()}/${CFG.dailyLimit})`);
    return 'sent';
  }

  // Verified on the live page: pager = button[data-testid="pagination-controls-next-button-visible"],
  // current page = [data-testid^="pagination-indicator-"][aria-current="true"] (aria-label "Page N").
  // On click the results vanish, URL gets ?page=N, indicator changes, new results render.
  const nextBtn = () => document.querySelector('[data-testid="pagination-controls-next-button-visible"]');
  const curPage = () => { const b = [...document.querySelectorAll('[data-testid^="pagination-indicator-"]')].find(x => x.getAttribute('aria-current') === 'true'); return b ? b.getAttribute('aria-label') : null; };

  async function goNextPage() {
    const nx = nextBtn();
    if (!nx || nx.disabled || nx.getAttribute('aria-disabled') === 'true') return false;
    const before = curPage();
    await humanClick(nx);
    // wait until indicator changes and results are rendered again (pager back)
    const ok = await waitFor(() => curPage() && curPage() !== before && nextBtn() !== null, 20000);
    if (!ok) { log('Page did not change (last page?)'); return false; }
    await sleep(rnd(2500, 4500)); // let results render
    (document.querySelector('main') || document.scrollingElement).scrollTo({ top: 0, behavior: 'smooth' });
    await sleep(rnd(800, 1500));
    log(`Now on ${curPage()}`);
    return true;
  }

  async function run() {
    if (running) return;
    running = true; stopFlag = false; setBtn();
    const cap = Math.min(CFG.dailyLimit, CFG.hardCap);
    let sinceBreak = 0, breakAt = rint(...CFG.longBreakEvery);
    try {
      while (!stopFlag && store.count() < cap) {
        await sleep(rnd(800, 1800));
        const links = connectLinks();           // snapshot of this page, processed once each
        log(`${curPage() || 'Page ?'}: ${links.length} Connect buttons`);
        for (const link of links) {
          if (stopFlag || store.count() >= cap) break;
          if (!document.contains(link)) continue;
          if (Math.random() < CFG.skipChance) { log(`Skipped ${nameOf(link)} (random)`); continue; }
          const res = await inviteOne(link);
          if (res === 'limit') { stopFlag = true; break; }
          if (res === 'sent') {
            sinceBreak++;
            if (sinceBreak >= breakAt) {
              const t = rnd(...CFG.longBreak); log(`Long break ${Math.round(t / 1000)}s`);
              await sleep(t); sinceBreak = 0; breakAt = rint(...CFG.longBreakEvery);
            } else {
              const t = rnd(...CFG.betweenInvites); log(`Waiting ${Math.round(t / 1000)}s`);
              await sleep(t);
            }
          }
          await idleWander();
        }
        if (stopFlag || store.count() >= cap) break;
        await humanScroll(rint(400, 800));      // scroll down to the pager like a person
        await sleep(rnd(600, 1400));
        if (!(await goNextPage())) { log('No more pages. Done.'); break; }
      }
    } catch (e) { console.error(e); log('Error: ' + e.message); }
    running = false; cursor.style.display = 'none'; setBtn();
    log(stopFlag ? 'Stopped.' : 'Finished.');
  }

  /* ================= UI PANEL ================= */
  const panel = document.createElement('div');
  panel.style.cssText = 'position:fixed;right:16px;bottom:16px;width:250px;background:#fff;border:1px solid #bbb;border-radius:10px;box-shadow:0 4px 16px rgba(0,0,0,.2);z-index:2147483646;font:12px/1.4 system-ui,sans-serif;padding:10px;color:#222';
  const mk = (tag, id, css, text) => { const e = document.createElement(tag); if (id) e.id = id; if (css) e.style.cssText = css; if (text) e.textContent = text; return e; };
  const title = mk('div', '', 'font-weight:600;margin-bottom:6px', 'Auto Connect (manual start)');
  const cnt = mk('div', 'ac-count', 'margin-bottom:6px');
  const l1 = mk('label', '', 'display:block;margin-bottom:6px', 'Daily limit ');
  const inp = mk('input', 'ac-limit', 'width:50px'); inp.type = 'number'; inp.min = 1; inp.max = CFG.hardCap; l1.appendChild(inp);
  const l2 = mk('label', '', 'display:block;margin-bottom:6px');
  const chk = mk('input', 'ac-note'); chk.type = 'checkbox'; l2.appendChild(chk); l2.appendChild(document.createTextNode(' Add note'));
  const btn = mk('button', 'ac-btn', 'width:100%;padding:8px;border:0;border-radius:6px;background:#0a66c2;color:#fff;cursor:pointer;font-weight:600;font-size:13px', 'Start');
  const lg = mk('div', 'ac-log', 'margin-top:6px;max-height:90px;overflow:auto;color:#555');
  [title, cnt, l1, l2, btn, lg].forEach(e => panel.appendChild(e));
  document.body.appendChild(panel);
  const $ = id => panel.querySelector('#' + id);
  $('ac-limit').value = CFG.dailyLimit;
  $('ac-note').checked = CFG.useNote;
  $('ac-limit').onchange = e => { CFG.dailyLimit = clamp(+e.target.value || 1, 1, CFG.hardCap); setBtn(); };
  $('ac-note').onchange = e => { CFG.useNote = e.target.checked; };
  $('ac-btn').onclick = () => { if (running) { stopFlag = true; log('Stopping after current step…'); } else run(); };
  function setBtn() {
    $('ac-btn').textContent = running ? 'Stop' : 'Start';
    $('ac-btn').style.background = running ? '#c0392b' : '#0a66c2';
    $('ac-count').textContent = `Today: ${store.count()} / ${CFG.dailyLimit}`;
  }
  function log(m) {
    const l = $('ac-log'); const d = document.createElement('div');
    d.textContent = new Date().toLocaleTimeString() + ' ' + m; l.prepend(d);
    while (l.children.length > 25) l.lastChild.remove();
    setBtn();
  }
  setBtn();
})();
