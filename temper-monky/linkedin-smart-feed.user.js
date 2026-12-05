// ==UserScript==
// @name         LinkedIn Smart Feed (achievement likes + congratulations)
// @namespace    local.linkedin.smartfeed
// @version      1.0.0
// @description  Scans the LinkedIn feed, classifies posts offline (achievement / tech / hiring / bad news / promoted), likes achievements and clicks LinkedIn's own "Congratulations" suggestion chip (no custom text) for 1st/2nd-degree people. Human-like timing. Dry-run mode on by default.
// @match        https://www.linkedin.com/feed/*
// @grant        GM_getValue
// @grant        GM_setValue
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  /* ================= CONFIG ================= */
  const CFG = {
    dryRun: true,                 // log decisions only; untick in the panel to act for real
    likeAchievements: true,
    likeTech: false,              // you chose "Achievements" only; tick in panel to also like tech news
    commentAchievements: true,
    allowedDegrees: ['1st', '2nd'],
    commentJobCards: true,        // job-update cards do NOT show the connection degree; untick to like only on them
    maxLikesPerDay: 60,
    maxCommentsPerDay: 15,
    maxPostsPerRun: 60,           // posts evaluated per Start
    minScoreLike: 3,
    minScoreComment: 4,
    skipChance: 0.08,             // occasionally ignore a qualifying post, like a human
    dwellPerChar: 12,             // ms of "reading" per character of post text
    typeDelay: [60, 190],
    betweenActions: [4000, 12000],
  };

  /* ================= PURE CLASSIFIER (tested offline) ================= */
  // CLASSIFIER-START
  const RX = {
    negative: /(laid off|layoffs?|lost my (job|father|mother|dad|mom)|passed away|rest in peace|\bR\.?I\.?P\b|condolences?|sad news|heartbroken|funeral|tragic|tragedy|unfortunately|diagnosed|cancer|accident|bereave|mourning)/i,
    hiring: /(we.?re hiring|is hiring|are hiring|hiring for|#hiring|open positions?|apply now|job opening|we are looking for|looking for (a|an) |open to work|dm me your (cv|resume)|send your (cv|resume))/i,
    announce: /(happy to share|excited to (share|announce|join)|thrilled|pleased to (share|announce)|proud to|humbled|delighted|grateful to announce|honou?red to)/i,
    firstPerson: /\b(i|i'm|i’m|i am|i've|i’ve|we|we're|we’re|we've|we’ve|my|our)\b/i,
    reactionHeader: /(likes this|loves this|celebrates this|supports this|finds this (insightful|funny)|commented on this|reposted this|shared this)/i,
  };
  const TYPES = {
    job: /(started a new position|new position|new role|new job|starting a new|i.?m starting as|joined\b.{0,40}\bas\b|joining\b.{0,40}\bas\b|excited to join|onboard(ed|ing)|internship|intern at|offer from|accepted an offer)/i,
    promotion: /(promot(ed|ion)|stepping into|new title|elevated to|promoted to)/i,
    certification: /(certif(ied|ication)|completed\b.{0,40}\b(course|program|bootcamp|specialization)|earned\b.{0,30}\b(badge|credential)|passed the .{0,30}exam)/i,
    graduation: /(graduat(ed|ion|ing)|convocation|completed my (degree|bachelor|master|thesis)|defended my)/i,
    award: /(\baward\b|\bwon\b|winner|first place|1st place|2nd place|runner[- ]up|champions?\b|hackathon|finalist|recognized as|top \d+\b)/i,
    launch: /(\blaunch(ed|ing)\b|just shipped|we.?re live|going live|product hunt|open[- ]sourced|released my|released our|published my|published our)/i,
    anniversary: /(work anniversary|\d+ years? (at|with)\b|celebrat\w+ \d+ years?)/i,
    milestone: /(milestone|\b\d+k (followers|users|stars|downloads)|raised\b.{0,20}\b(seed|series|funding)|reached \d+|100 days)/i,
  };
  const TECH_WORDS = ['ai', 'llm', 'gpt', 'claude', 'openai', 'anthropic', 'gemini', 'rust', 'python', 'javascript', 'typescript', 'react', 'nodejs', 'node.js', 'kubernetes', 'docker', 'open source', 'open-source', 'github', 'api', 'devops', 'cloud', 'aws', 'azure', 'gcp', 'cybersecurity', 'saas', 'software', 'developer', 'programming', 'machine learning', 'deep learning', 'framework', 'database', 'backend', 'frontend', 'startup', 'blockchain', 'linux'];

  function classify(p) {
    // p: {text, header, isCompany, promoted, jobCard}
    const out = { type: null, score: 0, tech: 0, flags: [], reasons: [] };
    const all = (p.header + ' ' + p.text).slice(0, 1500);
    if (p.promoted) { out.flags.push('promoted'); return out; }
    if (RX.negative.test(all)) { out.flags.push('negative'); return out; }
    let best = null, bestHits = 0;
    for (const [k, rx] of Object.entries(TYPES)) {
      const m = all.match(new RegExp(rx.source, 'gi'));
      if (m && m.length > bestHits) { best = k; bestHits = m.length; }
    }
    if (p.jobCard && !best) best = 'job';
    if (best) {
      let s = Math.min(bestHits, 2) * 2;
      out.reasons.push(`${best}x${bestHits}`);
      if (RX.firstPerson.test(p.text.slice(0, 250))) { s += 1; out.reasons.push('first-person'); }
      if (RX.announce.test(all)) { s += 1; out.reasons.push('announce'); }
      if (p.jobCard) { s += 3; out.reasons.push('job-card'); }
      if (RX.hiring.test(all)) { s -= 3; out.flags.push('hiring'); }
      if (p.isCompany) { s -= 1; out.flags.push('company'); }
      out.type = best; out.score = s;
    }
    const lower = ' ' + all.toLowerCase().replace(/[^\p{L}\p{N}.\- ]/gu, ' ') + ' ';
    out.tech = TECH_WORDS.filter(w => lower.includes(' ' + w + ' ') || lower.includes(' ' + w + 's ')).length;
    return out;
  }

  const cleanFirst = n => {
    if (!n) return '';
    const w = n.replace(/^(dr|prof|eng|mr|mrs|ms|er|ir)\.?\s+/i, '').trim().split(/\s+/)[0] || '';
    return /^\p{L}[\p{L}'’-]*$/u.test(w) ? w : '';
  };
  // CLASSIFIER-END

  /* ================= HELPERS ================= */
  const rnd = (a, b) => a + Math.random() * (b - a);
  const rint = (a, b) => Math.floor(rnd(a, b + 1));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const wait = ([a, b]) => sleep(rnd(a, b));
  const today = () => new Date().toISOString().slice(0, 10);
  const mainEl = () => document.querySelector('main') || document.scrollingElement; // verified: <main> is the scroller

  const store = {
    daily(k) { return GM_getValue('d_day', '') === today() ? GM_getValue('d_' + k, 0) : 0; },
    inc(k) { if (GM_getValue('d_day', '') !== today()) { GM_setValue('d_day', today()); GM_setValue('d_likes', 0); GM_setValue('d_comments', 0); } GM_setValue('d_' + k, GM_getValue('d_' + k, 0) + 1); },
    seen(key) { return (GM_getValue('seen', [])).includes(key); },
    markSeen(key) { const s = GM_getValue('seen', []); if (!s.includes(key)) { s.push(key); if (s.length > 1500) s.splice(0, s.length - 1500); GM_setValue('seen', s); } },
  };

  let running = false, stopFlag = false;
  const sessionSeen = new Set();

  /* ================= FAKE CURSOR + HUMAN CLICK ================= */
  const cursor = document.createElement('div');
  Object.assign(cursor.style, { position: 'fixed', width: '14px', height: '14px', borderRadius: '50%', background: 'rgba(220,40,40,.75)', border: '2px solid #fff', zIndex: 2147483647, pointerEvents: 'none', left: '0px', top: '0px', display: 'none' });
  document.body.appendChild(cursor);
  let mx = rnd(200, 600), my = rnd(200, 500);

  function fire(el, type, x, y) {
    const o = { bubbles: true, cancelable: true, clientX: x, clientY: y, screenX: x, screenY: y, button: 0 };
    el.dispatchEvent(type.startsWith('pointer') ? new PointerEvent(type, { ...o, pointerId: 1, pointerType: 'mouse', isPrimary: true }) : new MouseEvent(type, o));
  }
  async function moveTo(x, y) {
    cursor.style.display = 'block';
    const sx = mx, sy = my, dist = Math.hypot(x - sx, y - sy);
    const steps = clamp(Math.round(dist / 9), 18, 70);
    const c1 = { x: sx + (x - sx) * rnd(.2, .4) + rnd(-80, 80), y: sy + (y - sy) * rnd(.1, .4) + rnd(-80, 80) };
    const c2 = { x: sx + (x - sx) * rnd(.6, .85) + rnd(-50, 50), y: sy + (y - sy) * rnd(.6, .9) + rnd(-50, 50) };
    for (let i = 1; i <= steps; i++) {
      let t = i / steps; t = t < .5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      const u = 1 - t;
      const px = u*u*u*sx + 3*u*u*t*c1.x + 3*u*t*t*c2.x + t*t*t*x + rnd(-1, 1);
      const py = u*u*u*sy + 3*u*u*t*c1.y + 3*u*t*t*c2.y + t*t*t*y + rnd(-1, 1);
      mx = px; my = py; cursor.style.left = px - 7 + 'px'; cursor.style.top = py - 7 + 'px';
      const tg = document.elementFromPoint(px, py);
      if (tg) { fire(tg, 'pointermove', px, py); fire(tg, 'mousemove', px, py); }
      await sleep(rnd(6, 22));
    }
  }
  async function humanClick(el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    await sleep(rnd(500, 1000));
    const r = el.getBoundingClientRect();
    const x = r.left + r.width * rnd(.3, .7), y = r.top + r.height * rnd(.3, .7);
    await moveTo(x, y);
    await sleep(rnd(120, 400));
    const t = document.elementFromPoint(x, y) || el;
    fire(t, 'pointerover', x, y); fire(t, 'mouseover', x, y);
    fire(t, 'pointerdown', x, y); fire(t, 'mousedown', x, y);
    await sleep(rnd(40, 130));
    fire(t, 'pointerup', x, y); fire(t, 'mouseup', x, y);
    el.click(); // native click (verified to work on the like/comment buttons)
  }
  async function humanType(box, text) {
    box.focus();
    for (const ch of text) {
      document.execCommand('insertText', false, ch);
      let d = rnd(...CFG.typeDelay);
      if (',.!?'.includes(ch)) d += rnd(150, 400);
      if (Math.random() < .04) d += rnd(300, 900);
      await sleep(d);
    }
  }
  async function waitFor(fn, timeout = 6000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) { const v = fn(); if (v) return v; await sleep(150); }
    return null;
  }

  /* ================= FEED SELECTORS (verified on live page) ================= */
  // Post = [data-testid="mainFeed"] [role="listitem"][componentkey]  (the feed is virtualized: off-screen posts are unmounted)
  const posts = () => [...document.querySelectorAll('[data-testid="mainFeed"] [role="listitem"][componentkey]')];
  const likeBtn = p => p.querySelector('button[aria-label^="Reaction button state"]');       // "no reaction" -> "Like" after liking
  const commentBtn = p => p.querySelector('button[aria-label="Comment"]');
  const editor = p => p.querySelector('[role="textbox"][aria-label="Text editor for creating comment"]');
  const submitBtn = p => [...p.querySelectorAll('button')].find(b => b.innerText.trim() === 'Comment' && !b.getAttribute('aria-label')); // appears only after typing
  const isLiked = p => { const b = likeBtn(p); return !b || !/no reaction/i.test(b.getAttribute('aria-label')); };

  function extract(p) {
    const lines = p.innerText.split('\n').map(s => s.trim()).filter(Boolean);
    const box = p.querySelector('[data-testid="expandable-text-box"]');
    const header = lines.slice(0, 8).join(' ');
    const jobCard = [...p.querySelectorAll('p')].some(x => /’s job update$|'s job update$/.test(x.innerText.trim()));
    // author: aria "View <Name>’s profile" (person) or "View company: <Name>"
    const prof = [...p.querySelectorAll('[aria-label^="View "]')].map(e => e.getAttribute('aria-label')).find(a => /’s profile$|'s profile$|^View company:/.test(a)) || '';
    const isCompany = /^View company:/.test(prof);
    const name = isCompany ? prof.replace(/^View company:\s*/, '') : prof.replace(/^View\s+/, '').replace(/[’']s profile$/, '');
    const degree = (header.match(/•\s*(1st|2nd|3rd\+)/) || [])[1] || null;   // only searched in the header, never in comments
    // job-update cards: use the card lines only (an expandable box there would be someone's comment)
    const body = jobCard ? lines.slice(1, 5).join(' ') : (box ? box.innerText : lines.slice(1, 6).join(' '));
    return {
      key: p.getAttribute('componentkey'), name, first: cleanFirst(name), isCompany, degree, jobCard,
      promoted: lines.slice(0, 10).includes('Promoted'),
      reactionHeader: RX.reactionHeader.test(header),
      header, text: body,
    };
  }

  /* ================= DECISION ================= */
  function decide(info, c) {
    const d = { like: false, comment: false, why: [] };
    if (c.flags.includes('promoted')) { d.why.push('promoted'); return d; }
    if (c.flags.includes('negative')) { d.why.push('bad-news'); return d; }
    const ach = c.type && c.score >= CFG.minScoreLike && !c.flags.includes('hiring');
    if (ach && CFG.likeAchievements) { d.like = true; d.why.push(`achievement:${c.type} s=${c.score}`); }
    else if (CFG.likeTech && c.tech >= 2 && !c.flags.includes('hiring')) { d.like = true; d.why.push(`tech:${c.tech}`); }
    if (!d.like) { d.why.push(c.type ? `weak ${c.type} s=${c.score}` : 'not relevant'); return d; }
    if (ach && CFG.commentAchievements && c.score >= CFG.minScoreComment && !info.isCompany && info.name) {
      if (info.reactionHeader) d.why.push('no-comment: reaction/repost header');
      else if (info.degree && CFG.allowedDegrees.includes(info.degree)) { d.comment = true; d.why.push('degree ' + info.degree); }
      else if (!info.degree && info.jobCard && CFG.commentJobCards) { d.comment = true; d.why.push('job-card (degree unknown, opt-in)'); }
      else d.why.push(`no-comment: degree ${info.degree || 'unknown'}`);
    }
    return d;
  }

  /* ================= ACTIONS ================= */
  async function doLike(p) {
    if (store.daily('likes') >= CFG.maxLikesPerDay) { log('Daily like cap reached'); return false; }
    const b = likeBtn(p); if (!b || isLiked(p)) return false;
    await humanClick(b);
    const ok = await waitFor(() => isLiked(p), 4000);
    if (ok) { store.inc('likes'); return true; }
    log('Like did not register'); return false;
  }
  // LinkedIn's own suggestion chip. Seen as a leaf <div> "Congratulations! 🎉" inside
  // [data-testid="carousel"] > [data-testid="carousel-child-container"]. Only some posts (job-update cards) have it.
  const chipEl = p => {
    const leaf = [...p.querySelectorAll('[data-testid="carousel-child-container"] *')].find(e => e.children.length === 0 && /^\W*Congratulations/i.test(e.innerText.trim()));
    if (!leaf) return null;
    return leaf.closest('[data-testid="carousel-child-container"]').firstElementChild || leaf;
  };
  const commentCount = p => { const b = commentBtn(p); return b ? parseInt((b.innerText.match(/\d+/) || ['0'])[0], 10) : 0; };

  async function doChip(p) {
    if (store.daily('comments') >= CFG.maxCommentsPerDay) { log('Daily comment cap reached'); return false; }
    const chip = chipEl(p);
    if (!chip) { log('  no Congratulations chip on this post -> like only'); return false; }
    const before = commentCount(p);
    await humanClick(chip);
    // Outcome A: chip opens the editor prefilled -> press the submit button.
    // Outcome B: chip posts directly -> comment counter goes up.
    const res = await waitFor(() => {
      if (commentCount(p) > before) return 'posted';
      const ed = editor(p), sb = submitBtn(p);
      if (ed && ed.innerText.trim() && sb && !sb.disabled) return 'needs-submit';
      return null;
    }, 8000);
    if (res === 'needs-submit') {
      await wait([800, 1800]);
      await humanClick(submitBtn(p));
      const ok = await waitFor(() => commentCount(p) > before, 8000);
      if (!ok) { log('Submitted chip comment, count did not change (check manually)'); }
      store.inc('comments'); log('Clicked Congratulations chip (+ submit)'); return true;
    }
    if (res === 'posted') { store.inc('comments'); log('Clicked Congratulations chip (posted directly)'); return true; }
    log('Chip click had no visible effect (nothing posted)'); return false;
  }

  /* ================= MAIN LOOP ================= */
  async function run() {
    if (running) return;
    running = true; stopFlag = false; setBtn();
    let evaluated = 0, idle = 0;
    log(CFG.dryRun ? 'DRY RUN: nothing will be clicked' : 'LIVE run');
    try {
      while (!stopFlag && evaluated < CFG.maxPostsPerRun && idle < 6) {
        const vh = innerHeight;
        const fresh = posts().filter(p => {
          const k = p.getAttribute('componentkey'); if (sessionSeen.has(k)) return false;
          const r = p.getBoundingClientRect(); return r.bottom > 80 && r.top < vh * 0.85;
        });
        if (!fresh.length) {
          const sc = mainEl(), before = sc.scrollTop;
          sc.scrollBy({ top: rint(350, 650), behavior: 'smooth' });
          await sleep(rnd(1200, 2400));
          idle = sc.scrollTop === before ? idle + 1 : 0;   // stuck at the end / still loading
          continue;
        }
        idle = 0;
        for (const p of fresh) {
          if (stopFlag) break;
          const info = extract(p); sessionSeen.add(info.key); evaluated++;
          if (store.seen(info.key)) { continue; }
          const c = classify({ text: info.text, header: info.header, isCompany: info.isCompany, promoted: info.promoted, jobCard: info.jobCard });
          const d = decide(info, c);
          const label = `${info.name || '?'} [${info.degree || (info.jobCard ? 'job-card' : '?')}] -> ${d.like ? 'LIKE' : 'skip'}${d.comment ? '+COMMENT' : ''} (${d.why.join('; ')})`;
          log(label);
          if (!d.like || isLiked(p) || Math.random() < CFG.skipChance) { if (d.like && !isLiked(p)) log('  (random skip)'); store.markSeen(info.key); continue; }
          if (CFG.dryRun) { if (d.comment) log(chipEl(p) ? '  would click the Congratulations chip' : '  no Congratulations chip -> like only'); continue; }
          // read the post like a person
          p.scrollIntoView({ behavior: 'smooth', block: 'center' });
          await sleep(clamp(info.text.length * CFG.dwellPerChar, 1500, 7000) + rnd(300, 1200));
          await doLike(p);
          if (d.comment) { await wait([1500, 4000]); await doChip(p); }
          store.markSeen(info.key);
          await wait(CFG.betweenActions);
        }
        if (!stopFlag) { mainEl().scrollBy({ top: rint(300, 600), behavior: 'smooth' }); await sleep(rnd(1000, 2200)); }
      }
    } catch (e) { console.error(e); log('Error: ' + e.message); }
    running = false; cursor.style.display = 'none'; setBtn();
    log(`${stopFlag ? 'Stopped' : 'Finished'}: ${evaluated} posts evaluated`);
  }

  /* ================= PANEL (DOM API only: LinkedIn blocks innerHTML) ================= */
  const panel = document.createElement('div');
  panel.style.cssText = 'position:fixed;left:16px;bottom:16px;width:270px;background:#fff;border:1px solid #bbb;border-radius:10px;box-shadow:0 4px 16px rgba(0,0,0,.2);z-index:2147483646;font:12px/1.4 system-ui,sans-serif;padding:10px;color:#222';
  const mk = (tag, id, css, text) => { const e = document.createElement(tag); if (id) e.id = id; if (css) e.style.cssText = css; if (text) e.textContent = text; return e; };
  const chkRow = (id, label, key) => { const l = mk('label', '', 'display:block;margin-bottom:4px'); const c = mk('input', id); c.type = 'checkbox'; c.checked = CFG[key]; c.onchange = () => { CFG[key] = c.checked; log(`${key} = ${c.checked}`); }; l.appendChild(c); l.appendChild(document.createTextNode(' ' + label)); return l; };
  const btn = mk('button', 'sf-btn', 'width:100%;padding:8px;border:0;border-radius:6px;background:#0a66c2;color:#fff;cursor:pointer;font-weight:600;font-size:13px;margin-top:4px', 'Start');
  const cnt = mk('div', 'sf-count', 'margin-bottom:6px');
  const lg = mk('div', 'sf-log', 'margin-top:6px;max-height:140px;overflow:auto;color:#555;font-size:11px');
  [mk('div', '', 'font-weight:600;margin-bottom:6px', 'Smart Feed (manual start)'), cnt,
    chkRow('sf-dry', 'Dry run (log only)', 'dryRun'),
    chkRow('sf-ctech', 'Also like tech news', 'likeTech'),
    chkRow('sf-cjob', 'Comment on job cards (degree unknown)', 'commentJobCards'),
    btn, lg].forEach(e => panel.appendChild(e));
  document.body.appendChild(panel);
  btn.onclick = () => { if (running) { stopFlag = true; log('Stopping after current step…'); } else run(); };
  function setBtn() {
    btn.textContent = running ? 'Stop' : 'Start';
    btn.style.background = running ? '#c0392b' : '#0a66c2';
    cnt.textContent = `Today: ${store.daily('likes')}/${CFG.maxLikesPerDay} likes, ${store.daily('comments')}/${CFG.maxCommentsPerDay} comments`;
  }
  function log(m) {
    const d = document.createElement('div'); d.textContent = new Date().toLocaleTimeString() + ' ' + m; lg.prepend(d);
    while (lg.children.length > 60) lg.lastChild.remove();
    console.log('[SmartFeed]', m); setBtn();
  }
  setBtn();
})();
