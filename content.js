(() => {
  'use strict';
  const USER = '[data-message-author-role="user"]';
  const ASSISTANT = '[data-message-author-role="assistant"]';
  const KEY = 'quoteBackV1';
  let records = {}, candidate = null, returnPoint = null, ready = false;
  let route = location.pathname;
  let existingQuestions = new Set();
  const turnOf = el => el.closest('[data-testid^="conversation-turn-"], article') || el;
  const bindings = new WeakMap();
  const normalize = s => s.replace(/[\u200b\u00ad]/g, '').replace(/\s+/g, ' ').trim();
  const textOf = el => {
    const copy = el.cloneNode(true);
    copy.querySelectorAll('.qb-control').forEach(n => n.remove());
    return copy.textContent || '';
  };
  const messageId = el => el.getAttribute('data-message-id') ||
    el.closest('[data-message-id]')?.getAttribute('data-message-id') || '';
  const messageKey = el => messageId(el) || ('text:' + textOf(el).replace(/\s+/g, ' ').trim());
  const list = () => [...document.querySelectorAll(ASSISTANT)];
  const panel = document.createElement('div');
  panel.className = 'qb-control qb-panel';
  panel.hidden = true;
  const back = document.createElement('button');
  back.type = 'button'; back.textContent = '返回回答 ↓';
  const notice = document.createElement('span');
  const close = document.createElement('button');
  close.type = 'button'; close.textContent = '×'; close.setAttribute('aria-label', '关闭回跳提示');
  panel.append(back, notice, close);
  document.body.append(panel);
  let navigation = 0;
  close.onclick = () => { navigation++; panel.hidden = true; };
  back.onclick = () => {
    navigation++;
    if (returnPoint?.isConnected) returnPoint.scrollIntoView({block: 'center', behavior: 'smooth'});
    else document.querySelector('main')?.lastElementChild?.scrollIntoView({block: 'end', behavior: 'smooth'});
    panel.hidden = true;
  };
  function status(text) { notice.textContent = text; panel.hidden = false; }
  async function save() {
    try { await chrome.storage.local.set({[KEY]: records}); }
    catch { status('位置暂时无法保存；当前页面仍可回跳。'); }
  }
  function capture() {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return;
    const range = selection.getRangeAt(0);
    const start = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    const end = range.endContainer.nodeType === 1 ? range.endContainer : range.endContainer.parentElement;
    const message = start?.closest(ASSISTANT);
    if (!message || end?.closest(ASSISTANT) !== message) return;
    const quote = range.toString();
    if (!normalize(quote)) return;
    const prefix = document.createRange();
    prefix.selectNodeContents(message); prefix.setEnd(range.startContainer, range.startOffset);
    const offset = prefix.toString().length;
    existingQuestions = new Set([...document.querySelectorAll(USER)].map(messageKey));
    const sourceText = textOf(message);
    candidate = {
      quote, offset, id: messageId(message), index: list().indexOf(message),
      before: sourceText.slice(Math.max(0, offset - 80), offset),
      after: sourceText.slice(offset + quote.length, offset + quote.length + 80),
      sourceText: normalize(sourceText), path: location.pathname,
      created: Date.now(), intentional: false
    };
  }
  document.addEventListener('pointerup', capture);
  document.addEventListener('selectionchange', () => {
    if (!candidate?.intentional) capture();
  });
  document.addEventListener('keyup', event => { if (event.key === 'Shift') capture(); });
  document.addEventListener('click', event => {
    const button = event.target.closest?.('button,[role="button"]');
    if (!button || button.closest('.qb-control') || !candidate) return;
    const label = [button.textContent, button.getAttribute('aria-label'), button.getAttribute('data-testid'), button.getAttribute('title')].filter(Boolean).join(' ');
    if (/quote|引用|reply to|回复选中|询问 ChatGPT|ask chatgpt/i.test(label)) candidate.intentional = true;
  }, true);
  // Keep a mapping from normalized UTF-16 offsets back to DOM Range offsets.
  function indexedText(raw) {
    const starts = [], ends = [];
    let value = '';
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (ch === '\u200b' || ch === '\u00ad') continue;
      const blank = /\s/.test(ch);
      if (blank && value.endsWith(' ')) { ends[ends.length - 1] = i + 1; continue; }
      value += blank ? ' ' : ch;
      starts.push(i); ends.push(i + 1);
    }
    return {value, starts, ends};
  }
  function passage(raw, anchor) {
    const quote = normalize(anchor.quote);
    if (!quote) return null;
    if (raw.slice(anchor.offset, anchor.offset + anchor.quote.length) === anchor.quote &&
        raw.slice(Math.max(0, anchor.offset - anchor.before.length), anchor.offset) === anchor.before &&
        raw.slice(anchor.offset + anchor.quote.length, anchor.offset + anchor.quote.length + anchor.after.length) === anchor.after) {
      return [anchor.offset, anchor.offset + anchor.quote.length];
    }
    const {value, starts, ends} = indexedText(raw);
    const before = normalize(anchor.before || ''), after = normalize(anchor.after || '');
    let best = null, bestScore = -1;
    for (let at = value.indexOf(quote); at >= 0; at = value.indexOf(quote, at + 1)) {
      const left = value.slice(Math.max(0, at - before.length - 1), at).trimEnd();
      const right = value.slice(at + quote.length, at + quote.length + after.length + 1).trimStart();
      let l = 0, r = 0;
      while (l < before.length && l < left.length && before[before.length-1-l] === left[left.length-1-l]) l++;
      while (r < after.length && r < right.length && after[r] === right[r]) r++;
      const score = l + r;
      if (score > bestScore) {
        bestScore = score;
        best = [starts[at], ends[at + quote.length - 1]];
      } else if (score === bestScore) best = null;
    }
    return best;
  }
  function locate(anchor, user) {
    const messages = list().filter(el => !user.isConnected || (el.compareDocumentPosition(user) & Node.DOCUMENT_POSITION_FOLLOWING));
    let source = anchor.id && messages.find(el => messageId(el) === anchor.id);
    if (!source) {
      const exact = messages.filter(el => normalize(textOf(el)) === anchor.sourceText);
      if (exact.length === 1) source = exact[0];
      else if (exact.includes(messages[anchor.index])) source = messages[anchor.index];
      else {
        const hits = messages.filter(el => normalize(textOf(el)).includes(normalize(anchor.quote)));
        if (hits.length === 1) source = hits[0];
      }
    }
    if (!source) return null;
    const walker = document.createTreeWalker(source, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let node, raw = '';
    while ((node = walker.nextNode())) {
      nodes.push({node, start: raw.length});
      raw += node.data;
    }
    const hit = passage(raw, anchor);
    if (!hit) return {source};
    const first = nodes.find(n => n.start + n.node.length > hit[0]);
    const last = nodes.find(n => n.start + n.node.length >= hit[1]);
    const range = document.createRange();
    range.setStart(first.node, hit[0] - first.start);
    range.setEnd(last.node, hit[1] - last.start);
    return {source, range};
  }
  function scrollToPassage(range, source) {
    const start = range.startContainer.parentElement;
    start.scrollIntoView({block: 'center', behavior: 'instant'});
    const scroller = document.scrollingElement;
    for (let el = start; el; el = el.parentElement) {
      if (el !== scroller && !/(auto|scroll|overlay)/.test(getComputedStyle(el).overflowY)) continue;
      if (el.scrollHeight <= el.clientHeight) continue;
      const rect = [...range.getClientRects()].find(r => r.height && r.width);
      if (!rect) { source.scrollIntoView({block: 'center'}); return; }
      const top = el === scroller ? 0 : el.getBoundingClientRect().top + el.clientTop;
      el.scrollBy({top: rect.top + rect.height / 2 - top - el.clientHeight / 2, behavior: 'instant'});
    }
  }
  let clearHighlight;
  function scrollContainer(el) {
    for (let node = el.parentElement; node; node = node.parentElement) {
      if (node.scrollHeight > node.clientHeight && /auto|scroll|overlay/.test(getComputedStyle(node).overflowY)) return node;
    }
    return document.scrollingElement;
  }
  async function jump(anchor, user) {
    const request = ++navigation;
    const path = location.pathname;
    returnPoint = turnOf(user).nextElementSibling || user;
    let found = locate(anchor, user);
    if (!found) {
      const scroller = scrollContainer(user);
      const previous = scroller.scrollTop;
      status('正在向上查找引用原文…');
      for (let step = 0; step < 12 && scroller.scrollTop > 0; step++) {
        scroller.scrollBy({top: -Math.max(1, scroller.clientHeight * 0.85), behavior: 'instant'});
        await new Promise(resolve => setTimeout(resolve, 160));
        if (request !== navigation || location.pathname !== path) return;
        found = locate(anchor, user);
        if (found) break;
      }
      if (!found) scroller.scrollTo({top: previous, behavior: 'instant'});
    }
    if (!found) { status('当前页面找不到引用原文，请向上加载较早的消息后重试。'); return; }
    if (clearHighlight) clearHighlight();
    const {source, range} = found;
    if (range) scrollToPassage(range, source);
    else source.scrollIntoView({block: 'center', behavior: 'instant'});
    const target = range?.startContainer.parentElement || source;
    if (range && globalThis.Highlight && globalThis.CSS?.highlights) {
      CSS.highlights.set('qb-original', new Highlight(range));
    } else target.classList.add('qb-flash');
    const timer = setTimeout(() => clearHighlight(), 3500);
    clearHighlight = () => {
      clearTimeout(timer);
      globalThis.CSS?.highlights?.delete('qb-original');
      target.classList.remove('qb-flash');
      clearHighlight = null;
    };
    status(range ? '已回到引用原文' : '已回到原消息，无法确定引用文字的位置');
  }
  document.addEventListener('click', event => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const target = event.target.closest?.('*');
    if (!target || target.closest('.qb-control, a, input, textarea, [contenteditable="true"]')) return;
    const user = target.closest(USER) || target.closest('[data-testid^="conversation-turn-"], article')?.querySelector(USER);
    const anchor = user && bindings.get(user);
    const selected = window.getSelection();
    if (!anchor || (selected && !selected.isCollapsed && turnOf(user).contains(selected.anchorNode))) return;
    const quote = normalize(anchor.quote);
    for (let el = target; el && el !== turnOf(user); el = el.parentElement) {
      const label = normalize(textOf(el));
      const preview = label.replace(/(?:…|\.{3})$/, '').trimEnd();
      if (label === quote || (preview !== label && preview.length >= 8 && quote.startsWith(preview))) {
        event.preventDefault();
        event.stopPropagation();
        jump(anchor, user);
        return;
      }
    }
  }, true);
  function attach(el, anchor) {
    bindings.set(el, anchor);
    if (el.querySelector('.qb-link')) return;
    const button = document.createElement('button');
    button.className = 'qb-control qb-link'; button.type = 'button';
    button.textContent = '↩ 返回引用原文';
    button.title = anchor.quote.slice(0, 180);
    button.onclick = () => jump(bindings.get(el), el);
    el.append(button);
  }
  function scan() {
    if (!ready) return;
    if (route !== location.pathname) {
      navigation++;
      route = location.pathname;
      if (candidate?.path !== route) candidate = null;
      returnPoint = null;
      panel.hidden = true;
    }
    for (const el of document.querySelectorAll(USER)) {
      const key = route + '|' + messageKey(el);
      if (records[key]) { attach(el, records[key]); continue; }
      if (!candidate || candidate.path !== route || Date.now() - candidate.created > 30 * 60 * 1000) continue;
      if (existingQuestions.has(messageKey(el))) continue;
      const userText = normalize(textOf(el));
      if (!userText) continue;
      const contains = userText.includes(normalize(candidate.quote)) ||
        normalize(textOf(turnOf(el))).includes(normalize(candidate.quote));
      if (!contains && !candidate.intentional) continue;
      const anchor = {...candidate};
      delete anchor.intentional;
      records[key] = anchor; candidate = null;
      // Keep local storage bounded to the most recent 500 references.
      const keys = Object.keys(records).sort((a,b) => records[a].created - records[b].created);
      for (const old of keys.slice(0, Math.max(0, keys.length - 500))) delete records[old];
      attach(el, anchor); void save();
    }
  }
  let timer;
  const observer = new MutationObserver(() => {
    if (!timer) timer = setTimeout(() => { timer = null; scan(); }, 100);
  });
  (async () => {
    try { records = (await chrome.storage.local.get(KEY))[KEY] || {}; } catch { records = {}; }
    ready = true; scan();
    observer.observe(document.body, {childList: true, subtree: true});
  })();
})();
