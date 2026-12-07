// Wowhead page crawler: reads the pages of Wowhead's WoW Forever database slowly, from a browser tab.
//
// Wowhead answers page requests from scripts with 403, and a browser that asks too fast with a block of several
// minutes. So this runs inside a tab that is already on a Wowhead page (same-origin fetch), one page every 20 or so
// seconds. A record keeps the facts the imports read: the Quick Facts lines and the rows of each tab (who drops, who
// sells, ...) with their numbers only. Since record v3 it also carries `full`, the whole page as Wowhead gives it
// (names, Quick Facts with their text, every tab row whole, the map, the page's text, what its links name), which
// the tracker keeps in its answers table (app/wowheaddb.php) and never in the cache files (a guide's text too, record
// v7); screenshots and videos are never kept. What it read stays in the tab's IndexedDB, so a reload, a block or a closed tab
// loses nothing: load this file again and call WHC.start().
//
//   1. open https://www.wowhead.com/forever in a tab, open the console, paste this file
//   2. WHC.add('item', [213127, 216616]); WHC.start()
//   3. WHC.status()                       how far it is, and until when it waits after a block
//   4. WHC.save()                         downloads wowhead-pages.jsonl, one page a line
//   5. python tools/wowhead_pages.py merge wowhead-pages.jsonl      into tools/wowhead-pages/cache/
//
// docs/WOWHEAD-PAGES.md says what the pace is and why. The functions that read a page are pure and are also
// loaded by Node for the tests (tools/tests/test_wowhead_crawl.mjs).
(function (root) {
  'use strict';

  const VERSION = 10;                // of what a page record holds: raise it when extract() keeps more (2: model; 3: full; 4: comment links; 5: comments whole; 6: kill reputation; 7: a guide's text; 8: a quest's chain; 9: a series step of two quests side by side; 10: every quest of such a step)
  const SKIPPED = Symbol('expression');
  // tabs that hold what users wrote or uploaded, never game data
  const NOT_DATA = new Set(['comment', 'screenshot', 'video', 'commentpreview', 'replypreview', 'guide', 'forumpost', 'topic', 'user']);
  // every number of a page is kept (a page costs seconds of a slow crawl, a byte of disk costs nothing): a tab is cut
  // only past this many rows
  const MAX_ROWS = 20000;

  // ------------------------------------------------------------------ reading a page (pure)

  /** Skips a JavaScript expression that is no literal (WH.TERMS.droppedby, function () {...}): to the next ',', '}'
   *  or ']' outside brackets and strings. Returns the index after it. */
  function skipExpression(text, i) {
    let depth = 0;
    for (; i < text.length; i++) {
      const c = text[i];
      if (c === '"' || c === "'" || c === '`') { i = readString(text, i)[1] - 1; continue; }
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') { if (depth === 0) return i; depth--; }
      else if (c === ',' && depth === 0) return i;
    }
    return i;
  }

  function readString(text, i) {
    const quote = text[i];
    let out = '';
    for (i++; i < text.length; i++) {
      const c = text[i];
      if (c === quote) return [out, i + 1];
      if (c !== '\\') { out += c; continue; }
      const n = text[++i];
      if (n === 'u') { out += String.fromCharCode(parseInt(text.substr(i + 1, 4), 16)); i += 4; }
      else if (n === 'x') { out += String.fromCharCode(parseInt(text.substr(i + 1, 2), 16)); i += 2; }
      else out += ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0' })[n] ?? n;
    }
    throw new Error('string not closed');
  }

  const space = (text, i) => { while (i < text.length && /\s/.test(text[i])) i++; return i; };
  const NUMBER = /-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
  const WORD = /[A-Za-z_$][\w$]*/y;
  const WORDS = { true: true, false: false, null: null, undefined: null, NaN: null };

  /** Reads the JavaScript literal at text[i]: objects (keys quoted or bare), arrays, strings, numbers, true, false,
   *  null. A value that is an expression is skipped and read as SKIPPED. Returns [value, index after]. */
  function readLiteral(text, i) {
    i = space(text, i);
    const c = text[i];
    if (c === '{' || c === '[') {
      const close = c === '{' ? '}' : ']';
      const out = c === '{' ? {} : [];
      for (i = space(text, i + 1); ; i = space(text, i)) {
        if (i >= text.length) throw new Error('bracket not closed');
        if (text[i] === close) return [out, i + 1];
        if (text[i] === ',') { i++; continue; }
        let key = null;
        if (c === '{') {
          if (text[i] === '"' || text[i] === "'") [key, i] = readString(text, i);
          else { const from = i; while (i < text.length && /[\w$]/.test(text[i])) i++; key = text.slice(from, i); }
          i = space(text, i);
          if (text[i] !== ':' || key === '') throw new Error('no key at ' + i);
          i++;
        }
        let value;
        [value, i] = readLiteral(text, i);
        // a literal that goes on as an expression ([].concat(...), {...}.x): the whole is an expression
        const next = space(text, i);
        if (next < text.length && !',}]'.includes(text[next])) { value = SKIPPED; i = skipExpression(text, next); }
        if (c === '{') { if (value !== SKIPPED) out[key] = value; } else out.push(value === SKIPPED ? null : value);
      }
    }
    if (c === '"' || c === "'") {
      const [value, after] = readString(text, i);
      // "a" + b is an expression, not a string
      const next = space(text, after);
      return text[next] === '+' ? [SKIPPED, skipExpression(text, next)] : [value, after];
    }
    NUMBER.lastIndex = i;
    const number = NUMBER.exec(text);
    if (number) {
      const next = space(text, NUMBER.lastIndex);
      if (next >= text.length || ',}]'.includes(text[next])) return [Number(number[0]), NUMBER.lastIndex];
    }
    WORD.lastIndex = i;
    const word = WORD.exec(text);
    if (word && word[0] in WORDS) {
      const next = space(text, WORD.lastIndex);
      if (next >= text.length || ',}]'.includes(text[next])) return [WORDS[word[0]], WORD.lastIndex];
    }
    return [SKIPPED, skipExpression(text, i)];
  }

  /** What is kept of a row: numbers, true/false, and whatever holds them. Text is dropped (null inside a list, so
   *  that positions keep their meaning); text that is only a number is kept as that number. */
  function facts(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'boolean' || value === null) return value;
    if (typeof value === 'string') return /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : undefined;
    if (Array.isArray(value)) return value.map(v => { const f = facts(v); return f === undefined ? null : f; });
    if (value && typeof value === 'object') {
      const out = {};
      for (const key of Object.keys(value)) { const f = facts(value[key]); if (f !== undefined) out[key] = f; }
      return out;
    }
    return undefined;
  }

  /** The Listview configs of a page, three ways Wowhead writes them: `new Listview({...})` as JavaScript or as JSON
   *  (data inline, or `data: someVariable` declared earlier as `var someVariable = [...]`), and a list page's
   *  `<script type="application/json" id="data.page.listPage.listviews">[{...}]</script>`. */
  function configs(html) {
    const out = [];
    const start = /new Listview\(\s*\{/g;
    for (let m; (m = start.exec(html));) {
      let config;
      try { config = readLiteral(html, m.index + m[0].length - 1)[0]; } catch (error) { continue; }
      if (!config || typeof config !== 'object') continue;
      if (config.data === undefined) {
        const named = new RegExp('\\bdata\\s*:\\s*([A-Za-z_$][\\w$]*)\\s*[,}]').exec(html.slice(m.index, m.index + 4000));
        const at = named ? html.search(new RegExp('\\b(?:var|let|const)\\s+' + named[1].replace(/\$/g, '\\$') + '\\s*=\\s*\\[')) : -1;
        if (at >= 0) { try { config.data = readLiteral(html, html.indexOf('[', at))[0]; } catch (error) { /* left without rows */ } }
      }
      out.push(config);
    }
    const json = /<script type="application\/json" id="data\.page\.listPage\.listviews">([\s\S]*?)<\/script>/.exec(html);
    if (json) {
      try { const list = JSON.parse(json[1]); for (const config of Array.isArray(list) ? list : [list]) if (config && typeof config === 'object') out.push(config); } catch (error) { /* not read */ }
    }
    return out;
  }

  /** How many rows a Listview says there are in all ("15,596 NPCs found (1,000 displayed)"), and whether it shows
   *  fewer. */
  function counted(config, shown) {
    let found = typeof config.totalCount === 'number' ? config.totalCount : typeof config._totalCount === 'number' ? config._totalCount : null;
    const note = typeof config.note === 'string' ? /^\s*(\d[\d,]*)\s/.exec(config.note) : null;
    if (found === null && note) found = Number(note[1].replace(/,/g, ''));
    return { found: found ?? shown, truncated: !!config._truncated || (found !== null && found > shown) };
  }

  /** The tabs of a page: {id: {template, rows, total?}}. */
  function listviews(html) {
    const tabs = {};
    for (const config of configs(html)) {
      const id = typeof config.id === 'string' ? config.id : null;
      const template = typeof config.template === 'string' ? config.template : '';
      if (!id || NOT_DATA.has(template) || !/^[\w-]{1,60}$/.test(id) || !Array.isArray(config.data)) continue;
      const data = config.data;
      const rows = data.slice(0, MAX_ROWS).map(facts).filter(r => r && typeof r === 'object' && !Array.isArray(r));
      const tab = { template, rows };
      if (data.length > MAX_ROWS) tab.total = data.length;
      const { found } = counted(config, data.length);
      if (found > rows.length) tab.total = found;
      tabs[id] = tab;
    }
    return tabs;
  }

  /** The Quick Facts lines ("Level: 13", "Start: [url=/forever/npc=123]"), link texts removed. */
  function quickFacts(html) {
    const call = /printHtml\(\s*(["'])/g;
    for (let m; (m = call.exec(html));) {
      let text, after;
      try { [text, after] = readString(html, m.index + m[0].length - 1); } catch (error) { continue; }
      if (!/^\s*,\s*["']infobox-contents-0["']/.test(html.slice(after, after + 60))) continue;
      // a line is the text of one [li]; a [li] that opens a list of its own gives its label first, then its children
      const lines = [];
      const open = [];
      const emit = line => { line = line.replace(/\[tooltip[^\]]*\][\s\S]*?\[\/tooltip\]/g, '').replace(/\[span[^\]]*\]|\[\/span\]/g, '').replace(/\[url=([^\]\s]*)[^\]]*\][\s\S]*?\[\/url\]/g, '[url=$1]').replace(/\s+/g, ' ').trim(); if (line && line.length <= 300) lines.push(line); };
      for (const part of text.split(/(\[li[^\]]*\]|\[\/li\]|\[ul[^\]]*\]|\[\/ul\])/)) {
        if (/^\[li/.test(part)) open.push('');
        else if (part === '[/li]') { if (open.length) emit(open.pop()); }
        else if (/^\[ul/.test(part)) { if (open.length) { emit(open[open.length - 1]); open[open.length - 1] = ''; } }
        else if (part !== '[/ul]' && open.length) open[open.length - 1] += part;
      }
      return lines;
    }
    return [];
  }

  /** What the page says it is: {type, typeId} of g_pageInfo, or null. */
  function pageInfo(html) {
    const m = /g_pageInfo\s*=\s*\{/.exec(html);
    if (!m) return null;
    try {
      const info = facts(readLiteral(html, m.index + m[0].length - 1)[0]);
      return info && typeof info.typeId === 'number' ? { type: info.type ?? null, typeId: info.typeId } : null;
    } catch (error) { return null; }
  }

  /** The model display ids the page's model viewer shows (`displayId = 140708`, `data-mv-display-id="140708"`): numbers
   *  only, at most eight, in the order the page gives them. */
  function models(html) {
    const out = [];
    for (const m of html.matchAll(/\bdisplayId\s*=\s*(\d+)|data-mv-display-id="(\d+)"/g)) {
      const id = Number(m[1] || m[2]);
      if (id > 0 && !out.includes(id)) out.push(id);
      if (out.length >= 8) break;
    }
    return out;
  }

  /** Where the page places things on its maps: g_mapperData's numbers ({zone: [{count, coords: [[x, y]...]}]}), or null. */
  function mapper(html) {
    const m = /\bg_mapperData\s*=\s*\{/.exec(html);
    if (!m) return null;
    try { const data = facts(readLiteral(html, m.index + m[0].length - 1)[0]); return data && Object.keys(data).length ? data : null; } catch (error) { return null; }
  }

  // ------------------------------------------------------------------ what comments point to (pure)
  //
  // Players' comments often say what the database pages do not ("Turns in to [npc=11705]", "Quest starts at ...",
  // "drops from ..."). No word of a comment is kept: only the rating it was given and each creature, object, item or
  // quest it links to, with what the words just before the link say the link is (the giver, where it is turned in, who
  // drops it, who sells it), as numbers. The tracker's "Wowhead comments" source reads them (app/wowheadpages.php).

  const COMMENT_KINDS = { npc: 1, object: 2, item: 3, quest: 4 };
  // 1 gives or starts it, 2 takes it (turned in), 3 drops it, 4 sells it, 0 only named
  const COMMENT_ROLES = [
    [2, /(turn(s|ed|ing)?\s*(it|this|them|the quest)?\s*in|hand(s|ed|ing)?\s*(it|this|them)?\s*in|return(s|ed)?\s+(it\s+)?to|deliver(s|ed)?\s+(it\s+)?to|complete[sd]?\s+(at|with)|ends?\s+(at|with))[^.!?\n]*$/],
    [1, /(start(s|ed|ing)?\s+(at|with|from|by)|pick(s|ed)?\s*(it|this)?\s*up|accept(s|ed)?|given\s+by|quest\s*giver|offered\s+by|get\s+(it|this|the quest)\s+from|from\s+the\s+npc)[^.!?\n]*$/],
    [3, /(drop(s|ped)?|loot(s|ed)?|farm(ed)?|kill(ing|ed)?)\b[^.!?\n]*$/],
    [4, /(sold\s+by|sells?|vendor|buy|bought|purchase[ds]?)\b[^.!?\n]*$/],
  ];

  /** The comments of a page as [[rating, [[role, kind, id], ...]], ...]: each comment that links something, numbers only. */
  function commentLinks(html) {
    const out = [];
    for (const m of html.matchAll(/var lv_comments\d*\s*=\s*\[/g)) {
      let list;
      try { [list] = readLiteral(html, m.index + m[0].length - 1); } catch (error) { continue; }
      for (const c of Array.isArray(list) ? list : []) {
        if (!c || typeof c.body !== 'string' || c.deleted) continue;
        const body = c.body.replace(/\\\//g, '/');
        const links = [];
        const link = /\[(npc|object|item|quest)=(\d+)[^\]]*\]|https?:\/\/(?:www\.)?wowhead\.com\/(?:forever\/)?(npc|object|item|quest)=(\d+)/g;
        for (let l; (l = link.exec(body));) {
          const kind = COMMENT_KINDS[l[1] || l[3]], id = Number(l[2] || l[4]);
          if (!kind || !(id > 0)) continue;
          // the words before the link, back to the start of its sentence: what they say the link is
          const before = body.slice(Math.max(0, l.index - 120), l.index).replace(/\[[^\]]*\]/g, ' ').toLowerCase();
          let role = (COMMENT_ROLES.find(([, re]) => re.test(before)) || [0])[0];
          // "[npc=5] drops it", "[npc=77] sells it": the words right after the link, in its sentence
          if (!role) {
            const after = body.slice(l.index + l[0].length, l.index + l[0].length + 160).replace(/\[[^\]]*\]/g, ' ').split(/[.!?\n]/)[0].toLowerCase();
            if (/^[^,;]{0,40}\b(drops?|dropped|loots?)\b/.test(after)) role = 3;
            else if (/^[^,;]{0,40}\b(sells?|sold)\b/.test(after)) role = 4;
          }
          if (!links.some(x => x[0] === role && x[1] === kind && x[2] === id)) links.push([role, kind, id]);
        }
        if (links.length) out.push([Number(c.rating) || 0, links.slice(0, 20)]);
      }
    }
    return out.slice(0, 50);
  }

  /** The comments of a page whole: [{id, date, rating, body, replies?: [{date, body}]}], the words as players wrote them
   *  (Wowhead's markup), newest Wowhead order kept; who wrote them is left out. Deleted ones are skipped; each body is
   *  cut to 8000 characters, the list to COMMENTS_MAX. */
  const COMMENTS_MAX = 200;
  function commentsWhole(html) {
    const out = [];
    const words = v => (typeof v === 'string' ? v.replace(/\\\//g, '/').slice(0, 8000) : '');
    for (const m of html.matchAll(/var lv_comments\d*\s*=\s*\[/g)) {
      let list;
      try { [list] = readLiteral(html, m.index + m[0].length - 1); } catch (error) { continue; }
      for (const c of Array.isArray(list) ? list : []) {
        if (!c || typeof c.body !== 'string' || c.deleted || !c.body.trim()) continue;
        const kept = { id: Number(c.id) || 0, date: typeof c.date === 'string' ? c.date : '', rating: Number(c.rating) || 0, body: words(c.body) };
        const replies = (Array.isArray(c.replies) ? c.replies : []).filter(r => r && typeof r.body === 'string' && r.body.trim() && !r.deleted)
          .map(r => ({ date: typeof r.creationdate === 'string' ? r.creationdate : (typeof r.date === 'string' ? r.date : ''), body: words(r.body) }));
        if (replies.length) kept.replies = replies;
        out.push(kept);
        if (out.length >= COMMENTS_MAX) return out;
      }
    }
    return out;
  }

  /** The ids a quest page links to in its rewards and its series: {series: [quest...], links: {item: [...], ...}}.
   *  Only read for quests: the series is a table of quest links in the Quick Facts column. */
  function questSeries(html) {
    const m = /\[table class=series\]([\s\S]*?)\[\\?\/table\]/.exec(html);
    if (!m) return null;
    const ids = [];
    const step = /\[(?:url=[^\]]*?\/quest=(\d+)|b\])/g;
    // a step is either a link to another quest or, in bold, the quest of this page (0 here: the reader knows its id)
    for (let s; (s = step.exec(m[1]));) ids.push(s[1] ? Number(s[1]) : 0);
    return ids.length ? ids : null;
  }

  /** The HTML of the page's infobox (<table class="infobox">, the box of the Quick Facts and what follows them), its
   *  inner tables included, or null. */
  function infoboxHtml(html) {
    const open = /<table\b[^>]*\bclass="[^"]*\binfobox\b[^"]*"[^>]*>/i.exec(html);
    if (!open) return null;
    const tag = /<(\/?)table\b[^>]*>/gi;
    tag.lastIndex = open.index + open[0].length;
    let depth = 1;
    for (let m; (m = tag.exec(html));) { depth += m[1] ? -1 : 1; if (!depth) return html.slice(open.index, m.index + m[0].length); }
    return html.slice(open.index, open.index + 60000);
  }

  /** The steps of a series table in HTML (<table class="series">, a row a step, the page's own quest in bold): the
   *  quest each row links to, 0 for the bold one. */
  function seriesRows(fragment) {
    const open = /<table\b[^>]*\bclass="[^"]*\bseries\b[^"]*"[^>]*>/i.exec(fragment);
    if (!open) return [];
    const end = fragment.indexOf('</table>', open.index);
    const out = [];
    for (const row of fragment.slice(open.index + open[0].length, end < 0 ? undefined : end).split(/<tr\b/i).slice(1)) {
      // a step may hold two quests side by side (either one, or both): the page's own one, in bold, stands for it
      if (/<b\b/i.test(row)) { out.push(0); continue; }
      const link = /quest=(\d+)/.exec(row);
      if (link) out.push(Number(link[1]));
    }
    return out;
  }

  /** Every quest of each step of a series table in HTML, a step a list (0 for the page's own quest, first in its
   *  step): [[97246], [0, 97220], [97222]]. null when no step holds more than one quest (the series says it all). */
  function seriesSteps(fragment) {
    const open = /<table\b[^>]*\bclass="[^"]*\bseries\b[^"]*"[^>]*>/i.exec(fragment);
    if (!open) return null;
    const end = fragment.indexOf('</table>', open.index);
    const out = [];
    for (const row of fragment.slice(open.index + open[0].length, end < 0 ? undefined : end).split(/<tr\b/i).slice(1)) {
      // the page's own quest, in bold, links nowhere: only the other quests of its step are links
      const own = /<b\b/i.test(row) ? [0] : [];
      const links = [...new Set([...row.matchAll(/quest=(\d+)/g)].map(m => Number(m[1])))];
      if (own.length || links.length) out.push(own.concat(links).slice(0, 8));
    }
    return out.some(step => step.length > 1) ? out.slice(0, 60) : null;
  }

  /** A heading as a key: lower case, words joined by '-' ("Requires Any" → requires-any). */
  const headingKey = text => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

  /**
   * Where a quest stands among others, as its page's infobox says it below the Quick Facts: {key: {title, quests}}, a
   * part for each heading that links quests ("Series", "Requires", "Requires Any", "Disables", "Opens Quests", ...:
   * Wowhead's own words, key headingKey of them). The series keeps its order, 0 for the page's own quest. A series
   * written as markup ([table class=series], questSeries) counts when the box has none, and a Quick Facts line that
   * names a breadcrumb gives 'breadcrumb'. {} when the page says nothing of it.
   */
  function questChain(html) {
    const out = {};
    const box = infoboxHtml(html);
    if (box) {
      // a heading of the box; the numbers of a series' rows (<th>1.</th>) are no headings
      const heads = [...box.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)].map(m => ({ at: m.index, end: m.index + m[0].length, title: htmlText(m[1]) }))
        .filter(h => h.title && !/^\d+\.?$/.test(h.title));
      heads.forEach((h, i) => {
        const key = headingKey(h.title);
        if (!key || key === 'quick-facts' || out[key]) return;
        const part = box.slice(h.end, i + 1 < heads.length ? heads[i + 1].at : box.length);
        const isSeries = /\bclass="[^"]*\bseries\b/i.test(part);
        const quests = isSeries ? seriesRows(part) : [...new Set([...part.matchAll(/quest=(\d+)/g)].map(m => Number(m[1])))];
        if (quests.length) out[key === 'series' || isSeries ? 'series' : key] = { title: h.title.slice(0, 80), quests: quests.slice(0, 60) };
        // a step of two or more quests side by side: all of them, as 'series-steps' (the series keeps one a step)
        const steps = isSeries && quests.length && !out['series-steps'] ? seriesSteps(part) : null;
        if (steps) out['series-steps'] = { title: 'Series steps', quests: steps };
      });
    }
    if (!out.series) {
      const rows = seriesRows(html);
      const series = rows.length ? rows : questSeries(html);
      if (series) out.series = { title: 'Series', quests: series.slice(0, 60) };
      const steps = rows.length ? seriesSteps(html) : null;
      if (steps) out['series-steps'] = { title: 'Series steps', quests: steps };
    }
    // Quick Facts lines that link quests: under a label of their own ("Requires:" then its list), or labelled on the
    // line ("Breadcrumb for: [url=/quest=5]"): 'quick-' and the label's key
    let label = '';
    for (const line of quickFactsText(html)) {
      const words = line.replace(/\[[^\]]*\]/g, '').trim();
      const quests = [...new Set([...line.matchAll(/quest=(\d+)/g)].map(m => Number(m[1])))];
      if (!quests.length) { label = /:\s*$/.test(words) ? words : ''; continue; }
      const own = /^([^:]{2,60}):/.exec(words);
      const title = (own ? own[1] : label.replace(/:\s*$/, '')) || words;
      const key = headingKey(title).slice(0, 34);
      if (key && !out['quick-' + key]) out['quick-' + key] = { title: title.slice(0, 80), quests: quests.slice(0, 60) };
      else if (key) out['quick-' + key].quests = [...new Set(out['quick-' + key].quests.concat(quests))].slice(0, 60);
      if (/breadcrumb/i.test(title) && !out.breadcrumb) out.breadcrumb = { title: title.slice(0, 80), quests };
    }
    return out;
  }

  /** questChain as numbers only, for the record: {key: [quest...]}. */
  function chainNumbers(chain) {
    const out = {};
    for (const [key, part] of Object.entries(chain)) out[key] = part.quests;
    return out;
  }

  // ------------------------------------------------------------------ the whole page (pure)
  //
  // Everything a database page says, for the tracker's answers table: the same reading as above with the text kept.
  // Tabs of what users wrote (NOT_DATA) are left out, and so are the comments, which are no part of the page's text.

  const FULL_MAX = 3 * 1048576;   // a whole page past this many characters of JSON: the linked names, then the rows, are cut

  /** The HTML entities a page's attributes and text use, as text. */
  function unescapeHtml(text) {
    return text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (all, e) => {
      const l = e.toLowerCase();
      if (l[0] === '#') return String.fromCodePoint(l[1] === 'x' ? parseInt(l.slice(2), 16) : parseInt(l.slice(1), 10));
      return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }[l];
    });
  }

  /** A <meta> tag's content ('og:title', 'description'), or null. */
  function metaTag(html, name) {
    const tag = new RegExp('<meta\\s[^>]*(?:property|name)="' + name.replace(/[.:]/g, '\\$&') + '"[^>]*>', 'i').exec(html);
    const content = tag && /\scontent="([^"]*)"/i.exec(tag[0]);
    return content ? unescapeHtml(content[1]).trim() : null;
  }

  /** The inner HTML of the first <div class="text"> (the page's own text: a quest's description, progress and
   *  completion, an item's notes), as text with its line breaks, or null. Comments are written elsewhere. */
  function pageText(html) {
    const open = /<div class="text"[^>]*>/i.exec(html);
    if (!open) return null;
    const tag = /<(\/?)div\b[^>]*>/gi;
    tag.lastIndex = open.index + open[0].length;
    let depth = 1, end = html.length;
    for (let m; (m = tag.exec(html));) { depth += m[1] ? -1 : 1; if (!depth) { end = m.index; break; } }
    const text = htmlText(html.slice(open.index + open[0].length, end));
    return text ? text.slice(0, 50000) : null;
  }

  /** A piece of a page's HTML as text with its line breaks: scripts left out, a line for every block. */
  function htmlText(fragment) {
    const inner = fragment
      .replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, '')
      .replace(/<br\s*\/?>|<\/(p|div|h\d|li|tr|table)>/gi, '\n')
      .replace(/<[^>]+>/g, '');
    return unescapeHtml(inner).replace(/[ \t\r\f\v]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  // the standings a gain stops at, as the server numbers them (creature_onkill_reputation MaxStanding)
  const STANDINGS = { hated: 0, hostile: 1, unfriendly: 2, neutral: 3, friendly: 4, honored: 5, revered: 6, exalted: 7 };
  // what a group of gains is for: 0 the game as it is (no label, Normal), 1 Seasonal, 2 Season of Mastery, 3 Heroic
  const GAIN_MODES = [[/\bseasonal\b/i, 1], [/\bsom\b|season of mastery/i, 2], [/\bheroic\b/i, 3]];

  /**
   * What killing the creature gives, from the page's "Gains" section ("After killing this NPC you will gain: 5
   * reputation with Argent Dawn (stops at Friendly)"): [{faction, value, until?, mode?, players?, name, label?}], in
   * the page's order. faction is the id its link names (0 when there is no link), value may be below 0, until the
   * standing it stops at (STANDINGS). A page that gives more than one version ("40 Player", "Seasonal 40 Player",
   * "SoM 20 Player", "Normal") labels each group: mode (GAIN_MODES) and players say which. name and label are text,
   * for the whole page only.
   */
  function reputation(html) {
    const at = html.search(/After killing this NPC you will gain/i);
    if (at < 0) return [];
    // the section ends with the next heading (Guides, Related); a page that has none is read 20,000 characters on
    const rest = html.slice(at, at + 20000);
    const next = rest.slice(1).search(/<h[1-3]\b/i);
    const section = next >= 0 ? rest.slice(0, next + 1) : rest;
    // a faction link becomes \u0001id\u0002 before the tags go, so its line keeps the id
    const marked = section.replace(/<a\b[^>]*?href="[^"]*?\bfaction=(\d+)[^"]*"[^>]*>/gi, '\u0001$1\u0002');
    const out = [];
    let label = '';
    for (const raw of htmlText(marked).replace(/^[\s\S]*?you will gain:?/i, '').split('\n')) {
      const ids = [...raw.matchAll(/\u0001(\d+)\u0002/g)].map(m => Number(m[1]));
      const line = raw.replace(/\u0001\d+\u0002/g, '').replace(/[\u0001\u0002]/g, '').trim();
      const m = /^(.*?[^\d,\-\s]\s*)?(-?\d[\d,]*) reputation with (.+?)(?:\s*\(stops at ([A-Za-z]+)\))?\.?$/.exec(line);
      if (!m) {
        // a label on a line of its own ("40 Player"), or the end of the gains
        if (/^(normal|heroic|seasonal|som|season of mastery)?\s*(\d+ player)?$/i.test(line) && line) { label = line; continue; }
        if (line) break;
        continue;
      }
      if (m[1] && m[1].trim()) label = m[1].trim();
      const gain = { faction: ids.length ? ids[ids.length - 1] : 0, value: Number(m[2].replace(/,/g, '')) };
      if (m[4] && m[4].toLowerCase() in STANDINGS) gain.until = STANDINGS[m[4].toLowerCase()];
      if (label) {
        const mode = (GAIN_MODES.find(([re]) => re.test(label)) || [0, 0])[1];
        if (mode) gain.mode = mode;
        const players = /(\d+)\s*player/i.exec(label);
        if (players) gain.players = Number(players[1]);
        gain.label = label;
      }
      gain.name = m[3].trim();
      out.push(gain);
      if (out.length >= 40) break;
    }
    return out;
  }

  /** The Quick Facts lines with their text: the markup as Wowhead writes it, link texts and all. */
  function quickFactsText(html) {
    const call = /printHtml\(\s*(["'])/g;
    for (let m; (m = call.exec(html));) {
      let text, after;
      try { [text, after] = readString(html, m.index + m[0].length - 1); } catch (error) { continue; }
      if (!/^\s*,\s*["']infobox-contents-0["']/.test(html.slice(after, after + 60))) continue;
      const lines = [];
      const open = [];
      const emit = line => { line = line.replace(/\s+/g, ' ').trim(); if (line) lines.push(line.slice(0, 2000)); };
      for (const part of text.split(/(\[li[^\]]*\]|\[\/li\]|\[ul[^\]]*\]|\[\/ul\])/)) {
        if (/^\[li/.test(part)) open.push('');
        else if (part === '[/li]') { if (open.length) emit(open.pop()); }
        else if (/^\[ul/.test(part)) { if (open.length) { emit(open[open.length - 1]); open[open.length - 1] = ''; } }
        else if (part !== '[/ul]' && open.length) open[open.length - 1] += part;
      }
      return lines;
    }
    return [];
  }

  /** What the page's links name (WH.Gatherer.addData(type, branch, {id: {name_enus, quality, icon, ...}})): {type: {id:
   *  {...}}}, the names of every creature, item, quest and spell the page shows. */
  function gathered(html) {
    const out = {};
    const call = /WH\.Gatherer\.addData\(\s*(\d+)\s*,\s*\d+\s*,\s*\{/g;
    for (let m; (m = call.exec(html));) {
      let data;
      try { data = readLiteral(html, m.index + m[0].length - 1)[0]; } catch (error) { continue; }
      if (data && typeof data === 'object' && !Array.isArray(data)) out[m[1]] = Object.assign(out[m[1]] || {}, data);
    }
    return out;
  }

  /** The tabs of a page whole: {id: {template, name?, rows}} with every row as Wowhead gives it, names and all. */
  function listviewsWhole(html) {
    const tabs = {};
    for (const config of configs(html)) {
      const id = typeof config.id === 'string' ? config.id : null;
      const template = typeof config.template === 'string' ? config.template : '';
      if (!id || NOT_DATA.has(template) || !/^[\w-]{1,60}$/.test(id) || !Array.isArray(config.data)) continue;
      const tab = { template, rows: config.data.slice(0, MAX_ROWS).filter(r => r !== null && r !== undefined) };
      if (typeof config.name === 'string') tab.name = config.name;
      const { found } = counted(config, config.data.length);
      if (found > tab.rows.length) tab.total = found;
      tabs[id] = tab;
    }
    return tabs;
  }

  /** The whole page: {name, info, title, description, text, quick, tabs, map, links, comments}, each only when the page has it;
   *  cut to FULL_MAX characters of JSON (the linked names go first, then each tab's rows past 2000). */
  function whole(html) {
    const out = {};
    let info = null;
    const at = /g_pageInfo\s*=\s*\{/.exec(html);
    if (at) { try { info = readLiteral(html, at.index + at[0].length - 1)[0]; } catch (error) { info = null; } }
    const title = metaTag(html, 'og:title');
    const name = info && typeof info.name === 'string' && info.name ? info.name : title;
    if (name) out.name = name;
    if (info && typeof info === 'object') out.info = info;
    if (title) out.title = title;
    const description = metaTag(html, 'description');
    if (description) out.description = description;
    const text = pageText(html);
    if (text) out.text = text;
    const quick = quickFactsText(html);
    if (quick.length) out.quick = quick;
    const tabs = listviewsWhole(html);
    if (Object.keys(tabs).length) out.tabs = tabs;
    const map = /\bg_mapperData\s*=\s*\{/.exec(html);
    if (map) { try { const data = readLiteral(html, map.index + map[0].length - 1)[0]; if (data && Object.keys(data).length) out.map = data; } catch (error) { /* no map */ } }
    const links = gathered(html);
    if (Object.keys(links).length) out.links = links;
    const comments = commentsWhole(html);
    if (comments.length) out.comments = comments;
    const gains = reputation(html);
    if (gains.length) out.reputation = gains;
    if (JSON.stringify(out).length > FULL_MAX) { delete out.links; out.cut = true; }
    if (JSON.stringify(out).length > FULL_MAX && out.comments) out.comments = out.comments.slice(0, 20);
    if (JSON.stringify(out).length > FULL_MAX && out.tabs) {
      for (const tab of Object.values(out.tabs)) if (tab.rows.length > 2000) { tab.total = Math.max(tab.total || 0, tab.rows.length); tab.rows = tab.rows.slice(0, 2000); }
    }
    if (JSON.stringify(out).length > FULL_MAX) { delete out.tabs; delete out.text; }
    return out;
  }

  /**
   * One page as a record: {kind, id, v, status: 'ok', quick, tabs, map?, series?, full}; status 'missing' when Wowhead has
   * no such page (the answer is another page, or none); 'blocked' when the answer is no Wowhead page at all; 'odd'
   * when it is a Wowhead page this reader does not understand.
   */
  function extract(kind, id, html, httpStatus, finalUrl) {
    const record = { kind, id, v: VERSION };
    const info = pageInfo(html);
    if (httpStatus === 404 || /[?&]notFound=/.test(finalUrl || '')) return Object.assign(record, { status: 'missing' });
    if (httpStatus !== 200 || html.length < 5000 || !/wowhead/i.test(html)) return Object.assign(record, { status: 'blocked', http: httpStatus, bytes: html.length });
    if (info && info.typeId !== id) return Object.assign(record, { status: 'missing' });   // sent on to another page
    // a Wowhead page that does not say what it is: kept as 'odd' and counted, never read as "Wowhead has no such page"
    if (!info) return Object.assign(record, { status: 'odd', bytes: html.length });
    record.status = 'ok';
    record.quick = quickFacts(html);
    record.tabs = listviews(html);
    const map = mapper(html);
    if (map) record.map = map;
    if (kind === 'npc' || kind === 'object') { const model = models(html); if (model.length) record.model = model; }
    if (kind === 'quest') {
      // the series, and since record v8 every part of the infobox that links quests (prerequisites, exclusive ones)
      const chain = questChain(html);
      if (chain.series) record.series = chain.series.quests;
      if (Object.keys(chain).length) record.chain = chainNumbers(chain);
    }
    const said = commentLinks(html);
    if (said.length) record.comments = said;
    if (kind === 'npc') {
      // what a kill gives: numbers only here (faction, value, until, mode, players), the names in full
      const gains = reputation(html).map(({ name, label, ...numbers }) => numbers);
      if (gains.length) record.reputation = gains;
    }
    record.full = whole(html);
    if (kind === 'quest') { const chain = questChain(html); if (Object.keys(chain).length) record.full.chain = chain; }
    return record;
  }

  // ------------------------------------------------------------------ guides (pure)
  //
  // A guide is text Wowhead's editors wrote: how a dungeon is reached, its bosses and what they do, its rewards. Since
  // record v7 its text goes in `full` (the answers table only, as every page's words), with the guide's address. The
  // cache keeps of it only what is numbers: the items its tables link to, each with the tier its row names (Wowhead's
  // Craftsman's Writs guide gives each writ its tier, Journeyman, Expert, Artisan, the band of levels it drops in).
  // A guide index (/forever/guides/dungeons, key 'guides:dungeons') names guides: each one it links to is queued.

  /** The tier words a guide's row may hold, as numbers. */
  const GUIDE_TIERS = { journeyman: 1, expert: 2, artisan: 3 };
  /** A guide's path under /<branch>/guide/, as parseKey takes it. */
  const GUIDE_PATH = /^[a-z0-9-]{1,80}(\/[a-z0-9-]{1,80}){0,3}$/;
  const GUIDE_TEXT_MAX = 200000;     // characters of a guide's text, and of its markup, kept in full
  // the markup tags that name a database page, as Wowhead's link types number them (WH.Gatherer.addData)
  const MARKUP_TYPES = { npc: 1, object: 2, item: 3, itemset: 4, quest: 5, spell: 6, zone: 7, faction: 8, achievement: 10 };

  /** The guide body's markup ([h2]...[/h2], [npc=123], [table]...), as the page's printHtml call to "guide-body" holds
   *  it, or null when the page has none. */
  function guideMarkup(html) {
    const call = /printHtml\(\s*(["'])/g;
    for (let m; (m = call.exec(html));) {
      let text, after;
      try { [text, after] = readString(html, m.index + m[0].length - 1); } catch (error) { continue; }
      if (/^\s*,\s*["']guide-body["']/.test(html.slice(after, after + 60))) return text;
    }
    return null;
  }

  /** Wowhead markup as text with its line breaks: headings as '## ', list items as '- ', a table row a line with its
   *  cells between ' | ', a database link as its name with what it is ('Lord Kragg (npc 247195)'; the id alone when
   *  the page names no name), other tags left out. $links: the page's gathered names (gathered()). */
  function markupText(markup, links = {}) {
    const nameOf = (kind, id) => {
      const row = (links[MARKUP_TYPES[kind]] || {})[id];
      return row && typeof row.name_enus === 'string' ? row.name_enus : null;
    };
    const text = markup
      .replace(/\r\n?/g, '\n')
      .replace(/\[(npc|object|item|itemset|quest|spell|zone|faction|achievement)=(\d+)[^\]]*\]/gi, (all, kind, id) => {
        const name = nameOf(kind.toLowerCase(), id);
        return name ? name + ' (' + kind.toLowerCase() + ' ' + id + ')' : kind.toLowerCase() + ' ' + id;
      })
      .replace(/\[h(\d)\b[^\]]*\]/gi, (all, n) => '\n\n' + '#'.repeat(Math.min(6, Math.max(1, Number(n)))) + ' ')
      .replace(/\[\/h\d\]/gi, '\n')
      .replace(/\[li\b[^\]]*\]/gi, '\n- ')
      .replace(/\[tr\b[^\]]*\]/gi, '\n')
      .replace(/\[td\b[^\]]*\]/gi, ' | ')
      .replace(/\[br\]|\[\/(p|div|ul|ol|table|tab|tabs|pad)\]/gi, '\n')
      .replace(/\[\/?[a-z][\w-]*(?:[= ][^\]]*)?\]/gi, '');
    return unescapeHtml(text).replace(/[ \t\f\v]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  /** The text of the page's guide-body block (<div id="guide-body"> or class guide-body), when the guide's markup was
   *  already written out as HTML; null when there is none. */
  function guideBodyHtml(html) {
    const open = /<div\b[^>]*\b(?:id|class)="[^"]*\bguide-body\b[^"]*"[^>]*>/i.exec(html);
    if (!open) return null;
    const tag = /<(\/?)div\b[^>]*>/gi;
    tag.lastIndex = open.index + open[0].length;
    let depth = 1, end = html.length;
    for (let m; (m = tag.exec(html));) { depth += m[1] ? -1 : 1; if (!depth) { end = m.index; break; } }
    return htmlText(html.slice(open.index + open[0].length, end)) || null;
  }

  /** The guides a page links to (/forever/guide/<path>, in a link or in markup), each once, in the page's order. */
  function guideLinks(html, branch = 'forever') {
    const text = html.replace(/\\\//g, '/');
    const out = new Set();
    const link = new RegExp('/' + branch + '/guide/([a-z0-9-]{1,80}(?:/[a-z0-9-]{1,80}){0,3})(?![a-z0-9-])', 'g');
    for (const m of text.matchAll(link)) if (GUIDE_PATH.test(m[1])) out.add(m[1]);
    return [...out];
  }

  /** What is kept of a guide or a guide index whole: {url, name, title, description, text, markup, links, guides},
   *  each only when the page has it. */
  function guideWhole(html, url, branch) {
    const out = { url };
    const title = metaTag(html, 'og:title');
    let name = null;
    const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
    if (h1) name = htmlText(h1[1]) || null;
    if (name || title) out.name = name || title;
    if (title) out.title = title;
    const description = metaTag(html, 'description');
    if (description) out.description = description;
    const links = gathered(html);
    const markup = guideMarkup(html);
    // the body as markup; a page that wrote it out as HTML already is read from its guide-body block
    const text = markup !== null ? markupText(markup, links) : guideBodyHtml(html);
    if (text) out.text = text.slice(0, GUIDE_TEXT_MAX);
    if (markup) out.markup = markup.slice(0, GUIDE_TEXT_MAX);
    if (Object.keys(links).length) out.links = links;
    const guides = guideLinks(html, branch);
    if (guides.length) out.guides = guides;
    if (JSON.stringify(out).length > FULL_MAX) { delete out.links; out.cut = true; }
    return out;
  }

  /** A guide page as a record: {kind: 'guide', query, status, rows: [{id, tier?}]}: every item a table row of the
   *  guide links to (once; the first row with a tier gives it), with the tier word of a cell of that row. A guide's
   *  page holds its text as Wowhead markup in a script ([tr][td][item=264019][/td]...[td]Journeyman[/td][/tr], its
   *  slashes escaped); a table already turned into HTML (<tr><td><a href=".../item=264019/...">) is read too. */
  function extractGuide(query, html, httpStatus, finalUrl, branch = 'forever') {
    const record = { kind: 'guide', query, v: VERSION };
    if (httpStatus === 404 || /[?&]notFound=/.test(finalUrl || '')) return Object.assign(record, { status: 'missing' });
    if (httpStatus !== 200 || html.length < 5000 || !/wowhead/i.test(html)) return Object.assign(record, { status: 'blocked', http: httpStatus, bytes: html.length });
    const text = html.replace(/\\\//g, '/').replace(/\\[rnt]/g, ' ');
    const byId = new Map();
    const rows = (text.match(/\[tr\b[^\]]*\][\s\S]*?\[\/tr\]/gi) || []).concat(text.match(/<tr\b[\s\S]*?<\/tr>/gi) || []);
    for (const row of rows) {
      const ids = [...row.matchAll(/\[item=(\d+)|\/item=(\d+)/g)].map(m => Number(m[1] || m[2])).filter(id => id > 0);
      if (!ids.length) continue;
      let tier = null;
      for (const cell of row.match(/\[td\b[^\]]*\][\s\S]*?\[\/td\]|<td\b[^>]*>[\s\S]*?<\/td>/gi) || []) {
        const word = cell.replace(/\[[^\]]*\]|<[^>]*>/g, '').trim().toLowerCase();
        if (Object.prototype.hasOwnProperty.call(GUIDE_TIERS, word)) { tier = GUIDE_TIERS[word]; break; }
      }
      for (const id of new Set(ids)) {
        const have = byId.get(id);
        if (!have) byId.set(id, tier === null ? { id } : { id, tier });
        else if (have.tier === undefined && tier !== null) have.tier = tier;
      }
    }
    // a Wowhead page that says nothing of a guide is not understood; a guide without item tables is an empty answer
    if (!byId.size && !/guide/i.test(text)) return Object.assign(record, { status: 'odd', bytes: html.length });
    return Object.assign(record, { status: 'ok', rows: [...byId.values()].sort((a, b) => a.id - b.id),
      full: guideWhole(html, 'https://www.wowhead.com/' + branch + '/guide/' + query, branch) });
  }

  /** A guide index (/forever/guides/dungeons) as a record: {kind: 'guides', query, status, guides: [paths]}, every
   *  guide it links to (the cache keeps the paths: they are addresses, not words), and the page whole in full. */
  function extractGuideIndex(query, html, httpStatus, finalUrl, branch = 'forever') {
    const record = { kind: 'guides', query, v: VERSION };
    if (httpStatus === 404 || /[?&]notFound=/.test(finalUrl || '')) return Object.assign(record, { status: 'missing' });
    if (httpStatus !== 200 || html.length < 5000 || !/wowhead/i.test(html)) return Object.assign(record, { status: 'blocked', http: httpStatus, bytes: html.length });
    const guides = guideLinks(html, branch);
    if (!guides.length) return Object.assign(record, { status: 'odd', bytes: html.length });
    const full = guideWhole(html, 'https://www.wowhead.com/' + branch + '/guides/' + query, branch);
    delete full.markup;
    return Object.assign(record, { status: 'ok', guides, full });
  }

  // ------------------------------------------------------------------ list pages and the whole database (pure)
  //
  // A list page (/forever/npcs) shows at most 1,000 rows of a search and says how many it found. Filtered by an id
  // range (?filter=37:37;2:4;1:20000, "ID >= 1 and ID <= 20000") a list is whole when it found no more than it shows;
  // when it is cut, its range is split and asked again. So the lists name every id Wowhead has, a few hundred pages
  // for a whole branch, and the pages of the things are read after.

  /** The lists the whole crawl reads, in this order: the kind of page each row is, the filter criterion of the id
   *  (the list page names it too, see idCriterion), the highest id the first range asks for. */
  const LISTS = {
    npcs: { kind: 'npc', cr: 37, top: 400000 },
    objects: { kind: 'object', cr: 15, top: 800000 },
    quests: { kind: 'quest', cr: 30, top: 120000 },
    items: { kind: 'item', cr: 151, top: 400000 },
  };
  const LAST_ID = 2147483647;
  const PER_LIST = 1000;

  /** The filter criterion a list page names for "ID" (Filter.init's criteria), or null. */
  function idCriterion(html) {
    const at = html.indexOf('Filter.init(');
    const m = at < 0 ? null : /\{[^{}]*?"name"\s*:\s*"ID"[^{}]*\}/.exec(html.slice(at, at + 300000));
    const id = m && /"id"\s*:\s*(\d+)/.exec(m[0]);
    return id ? Number(id[1]) : null;
  }

  /** The query of a list page for ids lo..hi (both kept); lo..LAST_ID is asked as "ID >= lo" only. */
  function rangeQuery(list, cr, lo, hi) {
    return hi >= LAST_ID ? `${list}?filter=${cr};2;${lo}` : `${list}?filter=${cr}:${cr};2:4;${lo}:${hi}`;
  }

  /** {list, cr, lo, hi} of a query rangeQuery made, or of a bare list ('npcs': the whole list, no range yet). */
  function parseQuery(query) {
    const bare = /^([a-z-]+)$/.exec(query);
    if (bare) return { list: bare[1], cr: null, lo: null, hi: null };
    const two = /^([a-z-]+)\?filter=(\d+):\2;2:4;(\d+):(\d+)$/.exec(query);
    if (two) return { list: two[1], cr: Number(two[2]), lo: Number(two[3]), hi: Number(two[4]) };
    const one = /^([a-z-]+)\?filter=(\d+);2;(\d+)$/.exec(query);
    if (one) return { list: one[1], cr: Number(one[2]), lo: Number(one[3]), hi: LAST_ID };
    return null;
  }

  /** A list page as a record: {kind: 'list', query, status, rows, found, truncated, cr}. */
  function extractList(query, html, httpStatus) {
    const record = { kind: 'list', query, v: VERSION };
    if (httpStatus !== 200 || html.length < 5000 || !/wowhead/i.test(html)) return Object.assign(record, { status: 'blocked', http: httpStatus, bytes: html.length });
    const q = parseQuery(query);
    const main = configs(html).find(c => c && Array.isArray(c.data) && typeof c.template === 'string' && !NOT_DATA.has(c.template) && c.template !== 'generic-model');
    // a search that found nothing shows no list at all; a page that is no list page is not understood
    if (!main && !/Filter\.init|listPage|"ID"/.test(html)) return Object.assign(record, { status: 'odd', bytes: html.length });
    const data = main ? main.data : [];
    const rows = [];
    // every number of a row, as on a page: an item's stats too
    for (const row of data) {
      const kept = facts(row);
      if (kept && typeof kept === 'object' && !Array.isArray(kept) && typeof kept.id === 'number' && kept.id > 0) rows.push(kept);
    }
    let { found, truncated } = main ? counted(main, data.length) : { found: 0, truncated: false };
    // a range with nothing in it: Wowhead drops the filter and shows its whole list instead. A row outside the range
    // says so, and the range is empty
    if (q && q.lo !== null && rows.some(r => r.id < q.lo || r.id > q.hi)) { rows.length = 0; found = 0; truncated = false; }
    return Object.assign(record, { status: 'ok', rows, found, truncated, cr: idCriterion(html) ?? (q && q.cr) ?? (LISTS[q && q.list] || {}).cr ?? null });
  }

  /** The queries a cut list is split into: ranges of about 800 ids found each, at least two. A bare list starts at
   *  1..top, and top+1 and up is asked on its own. Nothing when the range cannot be split. */
  function splitList(record) {
    const q = parseQuery(record.query);
    if (!q || !record.truncated) return [];
    const cr = record.cr || (LISTS[q.list] || {}).cr;
    if (!cr) return [];
    let lo = q.lo, hi = q.hi;
    const out = [];
    if (lo === null) {
      lo = 1; hi = (LISTS[q.list] || {}).top || 400000;
      out.push(rangeQuery(q.list, cr, hi + 1, LAST_ID));
    } else if (hi >= LAST_ID) {
      // ids beyond the top: split up to the highest id seen, then the rest
      const seen = Math.max(lo, ...record.rows.map(r => r.id));
      out.push(rangeQuery(q.list, cr, seen + 1, LAST_ID));
      hi = seen;
    }
    if (hi <= lo) return out;
    const parts = Math.min(hi - lo + 1, Math.max(2, Math.ceil(record.found / (PER_LIST * 0.8))));
    const width = Math.ceil((hi - lo + 1) / parts);
    const ranges = [];
    for (let a = lo; a <= hi; a += width) ranges.push(rangeQuery(q.list, cr, a, Math.min(hi, a + width - 1)));
    return ranges.concat(out);
  }

  /** The pages worth reading of a whole list's rows: every npc, object and quest; of items, those whose page says
   *  more than the npc, object and quest pages do (a source other than crafted 1, drop 2, quest 4, vendor 5:
   *  fishing, gathering, containers ...). `only` (a Set): only these ids (Classic: the ids Forever has too). */
  function detailsOf(record, only) {
    const q = parseQuery(record.query);
    const list = q && LISTS[q.list];
    if (!list || record.status !== 'ok' || record.truncated) return [];
    const ids = [];
    for (const row of record.rows) {
      if (only && !only.has(row.id)) continue;
      if (list.kind === 'item' && !(Array.isArray(row.source) && row.source.some(s => ![1, 2, 4, 5].includes(s)))) continue;
      ids.push(row.id);
    }
    return { kind: list.kind, ids };
  }

  /** Whether a Forever page already holds what its Classic page would add: a loot tab with counts of at least 50
   *  looted corpses or opened chests; for a quest, any page at all. A Classic page is read only when not. */
  function richEnough(record) {
    if (!record || record.status !== 'ok') return false;
    if (record.kind === 'quest') return true;
    return Object.values(record.tabs || {}).some(tab => (tab.rows || []).some(row => typeof row.outof === 'number' && row.outof >= 50));
  }

  /** The npc and object pages an item or quest page names that are worth reading soon, as Forever queue keys: the
   *  creatures that drop the item (unless 15 or more do: a world drop), sell it, the chests and nodes it comes from,
   *  the creature or object that starts or ends the quest. Their own pages count better, and a new drop row from an npc
   *  page waits for the item's page anyway. */
  function namedBy(record) {
    if (!record || record.status !== 'ok') return [];
    const out = [];
    const tabs = record.tabs || {};
    if (record.kind === 'item') {
      const wanted = { 'dropped-by': 'npc', 'sold-by': 'npc', 'contained-in-object': 'object', 'mined-from-object': 'object', 'gathered-from-object': 'object' };
      for (const [tab, kind] of Object.entries(wanted)) {
        const rows = (tabs[tab] && tabs[tab].rows) || [];
        if (tab === 'dropped-by' && Math.max(rows.length, (tabs[tab] && tabs[tab].total) || 0) >= 15) continue;
        for (const row of rows) if (Number.isInteger(row.id) && row.id > 0) out.push(kind + ':' + row.id);
      }
    }
    if (record.kind === 'quest') {
      for (const line of record.quick || []) {
        if (!/^(Start|End)\s*:/i.test(line)) continue;
        for (const m of line.matchAll(/\/(npc|object)=(\d+)/g)) out.push(m[1] + ':' + Number(m[2]));
      }
    }
    return [...new Set(out)];
  }

  /** How much a page is worth, most first: the queue is always in this order. The tracker says which pages are which
   *  (Download the crawler); a page nobody named is 'bulk' (Forever) or 'classic'. */
  const TIERS = {
    list: 0,       // the lists: they name everything else
    wanted: -1,    // pages an administrator asked for (The Forge: a dungeon being built), before everything, the lists too
    gap: 1,        // an item a quest, recipe, mount, toy or spell waits for; a quest without giver or ender
    named: 2,      // a creature, vendor or chest a tier-1 page names
    gapOther: 3,   // an item that only lacks a source
    namedOther: 4, // what a tier-3 page names
    later: 4.5,    // what a release phase not open yet needs (docs/GATHER.md): read before it opens, after today's gaps
    missing: 5,    // a creature or object of the server whose data is missing (no stock, no loot, no trainer list)
    bulk: 6,       // the rest of Forever: the rows the server has, measured again
    classic: 8,    // Classic: only where Forever's counts are thin
  };
  const defaultTier = key => /^(classic\/)?list:/.test(key) ? TIERS.list : key.startsWith('classic/') ? TIERS.classic : TIERS.bulk;
  const tierOf = (tiers, key) => (tiers && key in tiers ? tiers[key] : defaultTier(key));
  /** Where a page of $tier goes: after every page worth as much or more. */
  function insertAt(queue, tiers, tier) {
    const i = queue.findIndex(k => tierOf(tiers, k) > tier);
    return i < 0 ? queue.length : i;
  }
  /** What the pages a page names are worth: the tier after its own, for the gaps; nothing (left where they are) else. */
  const namedTier = tier => tier <= TIERS.gap ? TIERS.named : tier <= TIERS.gapOther ? TIERS.namedOther : null;
  /** The tiers a crawl kept before 2026-11-16 (missing 3, gapOther 4, namedOther 5) as they are now: the items that
   *  only lack a source, and what they name, come before the server's creatures and objects whose data is missing. */
  const TIER_ORDER = 2;
  function retier(tiers) {
    const was = { 3: TIERS.missing, 4: TIERS.gapOther, 5: TIERS.namedOther };
    const out = {};
    for (const [key, tier] of Object.entries(tiers || {})) out[key] = tier in was ? was[tier] : tier;
    return out;
  }
  /** Where pages queued "first" go: after the leading pages asked for by hand (tier below the lists). */
  function headAfterWanted(queue, tiers) {
    let i = 0;
    while (i < queue.length && tierOf(tiers, queue[i]) < TIERS.list) i++;
    return i;
  }
  /** The queue in tier order, keeping the order within a tier. */
  const sortQueue = (queue, tiers) => queue.map((key, i) => [tierOf(tiers, key), i, key]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => x[2]);

  /** A queue key: [branch/]kind:id, or [branch/]list:query. No branch is Forever. */
  function parseKey(key) {
    const m = /^(?:([a-z-]+)\/)?([a-z]+):(.+)$/.exec(key);
    if (!m) return null;
    const branch = m[1] || 'forever';
    if (m[2] === 'list') return { branch, kind: 'list', query: m[3], path: '/' + branch + '/' + m[3] };
    // a guide: 'guide:professions/craftsmans-writs-overview-recipes-rewards'
    if (m[2] === 'guide') return GUIDE_PATH.test(m[3]) ? { branch, kind: 'guide', query: m[3], path: '/' + branch + '/guide/' + m[3] } : null;
    // a guide index: 'guides:dungeons' (/forever/guides/dungeons), whose guides are queued once it is read
    if (m[2] === 'guides') return GUIDE_PATH.test(m[3]) ? { branch, kind: 'guides', query: m[3], path: '/' + branch + '/guides/' + m[3] } : null;
    const id = Number(m[3]);
    return Number.isInteger(id) && id > 0 ? { branch, kind: m[2], id, path: '/' + branch + '/' + m[2] + '=' + id } : null;
  }
  const keyOf = (branch, kind, idOrQuery) => (branch === 'forever' ? '' : branch + '/') + kind + ':' + idOrQuery;

  // ------------------------------------------------------------------ the pace (pure)
  //
  // Wowhead does not say its limit; it blocks an address for about eight minutes when it asks too much. So the pace
  // is learned: it speeds up a little after each run of clean pages and slows down a lot after a block (the way TCP
  // finds a link's speed), and it remembers the pace a block came at, so it settles just above it instead of running
  // into it again. That memory fades slowly, so a limit that was raised is found too. A network error is no block: the
  // page is asked again after a growing wait, and the pace only eases when such errors keep coming.

  const PACE = {
    start: 30000,          // ms between two pages at first
    fastest: 8000,         // never faster than this
    slowest: 180000,       // never slower than this
    speedUpEvery: 15,      // clean pages in a row before a step faster
    speedUp: 0.92,         // ... of this much
    slowDown: 1.6,         // after a block
    margin: 1.2,           // stay this much slower than the pace a block came at
    fadeEvery: 60,         // clean pages at that margin before the remembered block pace fades ...
    fade: 0.95,            // ... by this much
    blockWait: 8.5 * 60000,
    longestBlockWait: 34 * 60000,
    errorWait: 15000,      // after a network error, doubled while they follow each other
    longestErrorWait: 10 * 60000,
  };

  /** A new pacer state, or the one kept from an earlier run. */
  function pacer(kept) {
    const p = Object.assign({ gap: PACE.start, blockedAt: 0, clean: 0, atMargin: 0, blocks: 0, errors: 0 }, kept || {});
    p.gap = Math.min(PACE.slowest, Math.max(PACE.fastest, Number(p.gap) || PACE.start));
    return p;
  }

  /** What an answer is: 'page' (a Wowhead page, or Wowhead saying it has none), 'block' (Wowhead refuses this address
   *  for a while), 'slow' (asked to slow down), 'error' (the network or Wowhead had a problem: ask again later). */
  function classify(httpStatus, bytes, record) {
    if (httpStatus === 405 || httpStatus === 403) return 'block';
    if (httpStatus === 429) return 'slow';
    if (!httpStatus || httpStatus >= 500 || httpStatus === 408) return 'error';
    if (record && record.status === 'blocked') return httpStatus === 200 ? 'error' : 'block';   // a short or foreign answer
    if (record && record.status === 'odd') return 'error';
    return 'page';
  }

  /** The pacer after an answer: {p, wait}: the new state, and how long to wait before anything else (ms). */
  function paced(p, answer, now = Date.now()) {
    p = Object.assign({}, p);
    let wait = 0;
    if (answer === 'page') {
      p.errors = 0; p.blocks = 0;
      const floor = Math.max(PACE.fastest, p.blockedAt * PACE.margin);
      if (++p.clean >= PACE.speedUpEvery) { p.clean = 0; p.gap = Math.max(floor, Math.round(p.gap * PACE.speedUp)); }
      // running at the margin for a long while: what blocked once may have been a busy hour, try a little closer
      if (p.blockedAt && p.gap <= floor * 1.01 && ++p.atMargin >= PACE.fadeEvery) { p.atMargin = 0; p.blockedAt = Math.round(p.blockedAt * PACE.fade); }
    } else if (answer === 'block') {
      p.blockedAt = Math.max(p.blockedAt * PACE.fade, p.gap);   // the pace that ran into it
      p.gap = Math.min(PACE.slowest, Math.round(p.gap * PACE.slowDown));
      p.clean = 0; p.atMargin = 0;
      wait = Math.min(PACE.blockWait * 2 ** p.blocks, PACE.longestBlockWait);
      p.blocks++;
    } else if (answer === 'slow') {
      p.gap = Math.min(PACE.slowest, Math.round(p.gap * 1.3)); p.clean = 0;
      wait = 60000;
    } else {
      // the network: wait longer each time; when it keeps failing the pace eases too (an overloaded line)
      wait = Math.min(PACE.errorWait * 2 ** p.errors, PACE.longestErrorWait);
      if (++p.errors % 3 === 0) p.gap = Math.min(PACE.slowest, Math.round(p.gap * 1.2));
      p.clean = 0;
    }
    return { p, wait };
  }

  const api = { commentLinks, commentsWhole, whole, pageText, htmlText, reputation, STANDINGS, quickFactsText, gathered, listviewsWhole, metaTag, FULL_MAX, namedBy, models, TIERS, defaultTier, tierOf, insertAt, headAfterWanted, namedTier, retier, sortQueue, VERSION, PACE, LISTS, readLiteral, facts, listviews, quickFacts, pageInfo, mapper, questSeries, questChain, seriesRows, seriesSteps, infoboxHtml, extract, extractList, extractGuide, extractGuideIndex, guideMarkup, markupText, guideBodyHtml, guideLinks, guideWhole, GUIDE_PATH, idCriterion, rangeQuery, parseQuery, splitList, detailsOf, richEnough, parseKey, keyOf, pacer, classify, paced };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }

  // ------------------------------------------------------------------ the crawl (browser only)

  const BRANCHES = /^(forever|classic)$/;
  const KINDS = /^(item|npc|quest|object|spell|zone|faction|itemset)$/;
  const store = {
    get: (key, fallback) => { try { const v = localStorage.getItem('whc.' + key); return v === null ? fallback : JSON.parse(v); } catch (error) { return fallback; } },
    set: (key, value) => { try { localStorage.setItem('whc.' + key, JSON.stringify(value)); } catch (error) { /* full or blocked */ } },
  };
  const state = {
    queue: [],                            // keys ('item:123', 'classic/npc:7', 'list:npcs'), in order; kept in IndexedDB
    tiers: {},                            // key => tier, for the pages the tracker or a gap's page made worth more
    pace: pacer(store.get('pace', null)), // the learned pace (see paced()), kept between runs
    jitter: 0.15,                         // each wait is the pace, give or take this share
    nextSlot: 0,                          // when the next request to Wowhead may leave, the page's own ones included
    blockedUntil: store.get('blockedUntil', 0),
    tries: {},                            // network errors per page in this run
    fetched: 0, skipped: 0, pageRequests: 0, running: false, last: null, startedAt: 0, lastAt: 0, note: '', log: [],
  };
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  // Wowhead counts the requests from this address, whoever in the tab makes them. So every fetch of this tab to
  // Wowhead itself waits its turn in one line: the crawler's pages and anything the page asks its own host for.
  // Requests to other hosts (the page's bot-check service among them) pass untouched.
  const pageFetch = root.__whcFetch || (root.__whcFetch = root.fetch.bind(root));
  async function turn() {
    const now = Date.now();
    const at = Math.max(now, state.nextSlot);
    state.nextSlot = at + state.pace.gap * (1 + (Math.random() * 2 - 1) * state.jitter);
    if (at > now) await sleep(at - now);
  }
  root.fetch = async function (input, init) {
    let own = false;
    try { own = new URL(typeof input === 'string' ? input : input.url, location.href).origin === location.origin; } catch (error) { /* not a URL: let fetch say so */ }
    if (own) { state.pageRequests++; await turn(); }
    return pageFetch(input, init);
  };

  // IndexedDB "whc": store "pages" holds what was read (key = the queue key), store "meta" the queue and the ids
  // each branch's lists named. A whole crawl is tens of thousands of keys: more than localStorage holds.
  let opening = null;
  function db() {
    return opening ??= new Promise((resolve, reject) => {
      const request = indexedDB.open('whc', 2);
      request.onupgradeneeded = () => {
        const handle = request.result;
        if (!handle.objectStoreNames.contains('pages')) handle.createObjectStore('pages', { keyPath: 'key' });
        if (!handle.objectStoreNames.contains('meta')) handle.createObjectStore('meta');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  async function tx(name, mode, work) {
    const handle = await db();
    return new Promise((resolve, reject) => {
      const t = handle.transaction(name, mode);
      const request = work(t.objectStore(name));
      t.oncomplete = () => resolve(request && request.result);
      t.onerror = t.onabort = () => reject(t.error);
    });
  }
  const pages = (mode, work) => tx('pages', mode, work);
  const meta = {
    get: key => tx('meta', 'readonly', s => s.get(key)),
    set: (key, value) => tx('meta', 'readwrite', s => s.put(value, key)),
  };
  let saving = null, saveAgain = false;
  /** Keeps the queue; writes coalesce, so a page every few seconds is one write each. */
  function keepQueue() {
    if (saving) { saveAgain = true; return saving; }
    saving = meta.set('queue', state.queue).catch(() => {}).then(() => { saving = null; if (saveAgain) { saveAgain = false; return keepQueue(); } });
    return saving;
  }
  const ready = (async () => {
    const kept = await meta.get('queue');
    // a crawler before 2026-11-15 kept its queue in localStorage
    const old = store.get('queue', null);
    state.queue = Array.isArray(kept) ? kept : Array.isArray(old) ? old : [];
    const tiers = await meta.get('tiers');
    state.tiers = tiers && typeof tiers === 'object' ? tiers : {};
    if ((await meta.get('tierOrder')) !== TIER_ORDER) {
      if (Object.keys(state.tiers).length) {
        state.tiers = retier(state.tiers);
        state.queue = sortQueue(state.queue, state.tiers);
        await meta.set('tiers', state.tiers).catch(() => {});
        await keepQueue();
      }
      await meta.set('tierOrder', TIER_ORDER).catch(() => {});
    }
    if (old) { try { localStorage.removeItem('whc.queue'); } catch (error) { /* blocked */ } await keepQueue(); }
  })();

  /** Puts keys in the queue: at its end, or {first: true} at its head (in their order). Keys already queued, and
   *  pages already read unless {again: true}, are left out. */
  async function enqueue(keys, options = {}) {
    await ready;
    const have = options.again ? new Set() : new Set(await pages('readonly', s => s.getAllKeys()));
    const queued = new Set(state.queue);
    const fresh = [];
    for (const key of keys) if (parseKey(key) && !queued.has(key) && !have.has(key)) { queued.add(key); fresh.push(key); }
    // "first" (a whole crawl's lists, the parts of a cut list) is first after the pages asked for by hand: those stay
    // at the head, or a crawl in its list phase would put new parts ahead of them after every list page
    if (options.first) state.queue.splice(headAfterWanted(state.queue, state.tiers), 0, ...fresh);
    else {
      // each after every page worth as much: a Forever page before the Classic ones already queued
      const byTier = new Map();
      for (const key of fresh) { const t = tierOf(state.tiers, key); if (!byTier.has(t)) byTier.set(t, []); byTier.get(t).push(key); }
      for (const t of [...byTier.keys()].sort((a, b) => a - b)) state.queue.splice(insertAt(state.queue, state.tiers, t), 0, ...byTier.get(t));
    }
    await keepQueue();
    return { added: fresh.length, queued: state.queue.length };
  }

  /** Makes pages worth $tier (a TIERS name or number) and moves them there, in their order: after every page worth as
   *  much or more. A page already worth more stays where it is; pages not queued yet are queued, pages read are not,
   *  unless {again: seconds}: then a page this tab read more than that long ago is read again (the tracker asks so for
   *  pages it wants to follow, such as the Craftsman's Writs, whose sources Wowhead may learn any day). */
  async function prioritize(keys, tier = TIERS.named, options = {}) {
    await ready;
    if (typeof tier === 'string') tier = TIERS[tier];
    if (!Number.isFinite(tier)) throw new Error('unknown tier');   // a number: 'later' sits between two (4.5)
    const have = new Set(await pages('readonly', s => s.getAllKeys()));
    const again = Number(options && options.again) || 0;
    // {minV: n}: a page this tab read with a record version below n is read again at once, however new (the tracker
    // asks so for the pages it wants comment links of, record v4: a whole crawl read many with v3 the day before)
    const minV = Number(options && options.minV) || 0;
    if (again > 0 || minV > 0) {
      const held = [...new Set(keys)].filter(k => have.has(k));
      const records = held.length ? await pages('readonly', s => { const out = []; for (const k of held) { const r = s.get(k); r.onsuccess = () => { if (r.result) out.push(r.result); }; } return { get result() { return out; } }; }) : [];
      const before = Math.floor(Date.now() / 1000) - again;
      for (const r of records) if (r.key && ((again > 0 && (r.fetched || 0) < before) || (r.v || 0) < minV)) have.delete(r.key);
    }
    if (tier === TIERS.wanted) {
      // a page asked for by hand that this tab read with an older record version (no model yet) is read again
      const held = [...new Set(keys)].filter(k => have.has(k));
      const records = held.length ? await pages('readonly', s => { const out = []; for (const k of held) { const r = s.get(k); r.onsuccess = () => { if (r.result) out.push(r.result); }; } return { get result() { return out; } }; }) : [];
      for (const r of records) if ((r.v || 0) < VERSION && r.key) have.delete(r.key);
    }
    const queued = new Set(state.queue);
    // a page asked for by hand is always put back at the head: pages queued "first" before this crawler kept them
    // behind it may stand in front of it
    const want = [...new Set(keys)].filter(k => parseKey(k) && !have.has(k) && !(queued.has(k) && tierOf(state.tiers, k) <= tier && tier !== TIERS.wanted));
    if (!want.length) return { moved: 0, queued: state.queue.length };
    const set = new Set(want);
    state.queue = state.queue.filter(k => !set.has(k));
    for (const key of want) state.tiers[key] = tier;
    state.queue.splice(insertAt(state.queue, state.tiers, tier), 0, ...want);
    await keepQueue();
    await meta.set('tiers', state.tiers).catch(() => {});
    return { moved: want.length, queued: state.queue.length };
  }

  /** Adds pages: add('item', [1, 2]), add('npc', [7], {branch: 'classic'}). */
  async function add(kind, ids, options = {}) {
    const branch = options.branch || 'forever';
    if (!KINDS.test(kind) || !BRANCHES.test(branch)) throw new Error('unknown kind or branch ' + branch + '/' + kind);
    return enqueue(ids.filter(id => Number.isInteger(Number(id)) && Number(id) > 0).map(id => keyOf(branch, kind, Number(id))), options);
  }

  /** The whole database: every list of each branch first (a few hundred pages), then the page of every npc, object
   *  and quest, and of the items whose page adds something (see detailsOf). Classic after Forever, and of Classic
   *  only the ids Forever has too whose Forever page lacks loot counts (see richEnough). The lists go ahead of
   *  whatever was queued; the pages they name go after it. */
  async function full(options = {}) {
    const branches = (options.branches || ['forever', 'classic']).filter(b => BRANCHES.test(b));
    const lists = (options.lists || Object.keys(LISTS)).filter(l => LISTS[l]);
    store.set('plan', { branches, lists, at: Date.now() });
    const keys = [];
    for (const branch of branches) for (const list of lists) keys.push(keyOf(branch, 'list', list));
    return enqueue(keys, { first: true, again: options.again });
  }

  /** After a list page: a cut list is split (the parts go to the head of the queue); a whole one adds its ids to the
   *  branch's set and queues the pages it names. */
  async function afterList(record, branch) {
    const parts = splitList(record);
    if (parts.length) { await enqueue(parts.map(q => keyOf(branch, 'list', q)), { first: true }); return parts.length + ' parts'; }
    const q = parseQuery(record.query);
    const list = q && LISTS[q.list];
    if (!list || record.truncated) return 'kept';
    const named = new Set((await meta.get('ids:' + branch + ':' + list.kind)) || []);
    for (const row of record.rows) named.add(row.id);
    await meta.set('ids:' + branch + ':' + list.kind, [...named]);
    if (!store.get('plan', null)) return record.rows.length + ' ids';
    const only = branch === 'forever' ? null : new Set((await meta.get('ids:forever:' + list.kind)) || []);
    const details = detailsOf(record, only);
    const added = await enqueue(details.ids.map(id => keyOf(branch, details.kind, id)));
    return record.rows.length + ' ids, ' + added.added + ' pages queued';
  }

  /** Reads one page: {answer, record?, note}. A page that does not come within a minute is a network error. */
  async function one(key) {
    const k = parseKey(key);
    if (!k) return { answer: 'skip', note: 'not a key' };
    // a Classic page whose Forever page already says enough is not asked
    if (k.branch !== 'forever' && k.kind !== 'list' && k.kind !== 'guide' && k.kind !== 'guides') {
      const forever = await pages('readonly', s => s.get(keyOf('forever', k.kind, k.id)));
      if (richEnough(forever)) return { answer: 'skip', note: 'Forever has it' };
    }
    let response, html;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 60000);
    try {
      await turn();
      if (!state.running) return { answer: 'stopped' };
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return { answer: 'error', note: 'offline' };
      response = await pageFetch(k.path, { credentials: 'same-origin', redirect: 'follow', signal: abort.signal });
      html = await response.text();
    } catch (error) {
      return { answer: 'error', note: error && error.name === 'AbortError' ? 'no answer within a minute' : String(error) };
    } finally { clearTimeout(timer); }
    const record = k.kind === 'list' ? extractList(k.query, html, response.status)
      : k.kind === 'guide' ? extractGuide(k.query, html, response.status, response.url, k.branch)
      : k.kind === 'guides' ? extractGuideIndex(k.query, html, response.status, response.url, k.branch)
      : extract(k.kind, k.id, html, response.status, response.url);
    if (k.branch !== 'forever') record.branch = k.branch;
    const answer = classify(response.status, html.length, record);
    // a page this reader does not understand, three times: kept as 'odd' so that the queue goes on
    const giveUp = answer === 'error' && record.status === 'odd' && (state.tries[key] || 0) >= 2;
    if (answer !== 'page' && !giveUp) return { answer, note: 'HTTP ' + response.status + ', ' + html.length + ' bytes' };
    record.key = key;
    record.fetched = Math.floor(Date.now() / 1000);
    await pages('readwrite', s => s.put(record));
    outbox.add(key);
    let said = '';
    if (k.kind === 'list' && record.status === 'ok') said = await afterList(record, k.branch);
    // a guide index: the guides it names, after today's gaps (those the tracker asks for first it queued itself)
    if (k.kind === 'guides' && record.status === 'ok') {
      const moved = await prioritize(record.guides.map(g => keyOf(k.branch, 'guide', g)), TIERS.later);
      said = record.guides.length + ' guides named, ' + moved.moved + ' queued';
    }
    // what a gap's page names comes next: the creatures and chests of an item, who gives or takes a quest
    const worth = k.branch === 'forever' && (k.kind === 'item' || k.kind === 'quest') ? namedTier(tierOf(state.tiers, key)) : null;
    if (worth !== null) {
      const moved = await prioritize(namedBy(record), worth);
      if (moved.moved) said = moved.moved + ' npc and object pages moved up to tier ' + worth;
    }
    return { answer: 'page', record, note: said };
  }

  function note(text) {
    state.note = new Date().toLocaleTimeString() + ' ' + text;
    state.log.push(state.note);
    if (state.log.length > 50) state.log.shift();
  }

  async function run() {
    await ready;
    if (state.running) return;
    state.running = true; state.startedAt = Date.now(); store.set('run', true);
    while (state.running && state.queue.length) {
      const left = state.blockedUntil - Date.now();
      if (left > 0) { await sleep(Math.min(left, 30000)); continue; }
      const key = state.queue[0];
      // a page this crawler cannot handle must not end the crawl unseen: it is asked again later, as after a network
      // error, and the log says why
      let result;
      try { result = await one(key); }
      catch (error) {
        const why = 'this crawler failed on ' + key + ': ' + (error && error.message || error);
        // the third time: set aside (WHC.state.failed), so that one page cannot hold up the queue
        if ((state.tries[key] || 0) >= 2) { note(why + ' (set aside)'); state.failed = (state.failed || []).concat(key); delete state.tries[key]; result = { answer: 'skip' }; }
        else result = { answer: 'error', note: why };
      }
      if (result.answer === 'stopped') break;
      if (result.answer === 'skip') { state.skipped++; const at = state.queue.indexOf(key); if (at >= 0) state.queue.splice(at, 1); keepQueue(); continue; }
      state.last = key + ' ' + (result.record ? result.record.status : result.answer); state.lastAt = Date.now();
      const before = state.pace.gap;
      const { p, wait } = paced(state.pace, result.answer);
      state.pace = p; store.set('pace', p);
      if (result.answer === 'page') {
        delete state.tries[key];
        state.fetched++;
        // a list may have put its parts at the head: take this key out where it is
        const at = state.queue.indexOf(key);
        if (at >= 0) state.queue.splice(at, 1);
        keepQueue();
        if (result.note) note(key + ': ' + result.note);
        if (p.gap < before) note('pace ' + Math.round(before / 1000) + ' -> ' + Math.round(p.gap / 1000) + ' s');
        continue;
      }
      state.blockedUntil = Date.now() + wait;
      store.set('blockedUntil', state.blockedUntil);
      if (result.answer === 'block' || result.answer === 'slow') {
        note(result.answer + ' (' + result.note + '): waiting ' + Math.round(wait / 60000) + ' min, pace ' + Math.round(before / 1000) + ' -> ' + Math.round(p.gap / 1000) + ' s');
      } else {
        // the network: the page is asked again after the wait, the queue keeps its order
        state.tries[key] = (state.tries[key] || 0) + 1;
        note('network (' + result.note + '): asking again in ' + Math.round(wait / 1000) + ' s');
      }
    }
    if (!state.queue.length) { store.set('run', false); state.note = state.note || 'queue done'; }
    state.running = false;
  }

  const shelf = key => { const k = parseKey(key); return k ? (k.branch === 'forever' ? '' : k.branch + ' ') + k.kind : '?'; };

  async function status() {
    await ready;
    const counts = {};
    for (const key of await pages('readonly', s => s.getAllKeys())) counts[shelf(key)] = (counts[shelf(key)] || 0) + 1;
    const queued = {};
    for (const key of state.queue) queued[shelf(key)] = (queued[shelf(key)] || 0) + 1;
    const byTier = {};
    for (const key of state.queue) { const t = tierOf(state.tiers, key); byTier[t] = (byTier[t] || 0) + 1; }
    const minutes = (Date.now() - state.startedAt) / 60000;
    const left = state.queue.length * state.pace.gap / 3600000;
    return {
      running: state.running, queued: state.queue.length, queuedByKind: queued, queuedByTier: byTier, read: counts, thisRun: state.fetched, skipped: state.skipped,
      perMinute: state.startedAt && minutes > 0.5 ? Math.round(state.fetched / minutes * 10) / 10 : null,
      paceSeconds: Math.round(state.pace.gap / 100) / 10, blockedAtSeconds: state.pace.blockedAt ? Math.round(state.pace.blockedAt / 100) / 10 : null,
      hoursLeft: Math.round(left * 10) / 10, plan: store.get('plan', null),
      pageRequests: state.pageRequests, last: state.last, secondsSinceLast: state.lastAt ? Math.round((Date.now() - state.lastAt) / 1000) : null,
      waitingFor: state.blockedUntil > Date.now() ? Math.round((state.blockedUntil - Date.now()) / 1000) + ' s' : null, note: state.note,
      link: link.origin ? { tracker: link.origin, connected: !!peer(), extension: viaExtension, toSend: outbox.size, sent: link.sent, last: link.last } : null,
      batchFiles: store.get('autosave', 0) ? { everyMinutes: store.get('autosave', 0), waiting: outbox.size } : null,
    };
  }

  /** The pages read, one JSON line each, sorted by key; {kind, branch, since} narrow it. Read with a cursor, so that
   *  a whole crawl is never all in memory as objects at once. */
  async function lines(options = {}) {
    const handle = await db();
    const out = [];
    await new Promise((resolve, reject) => {
      const request = handle.transaction('pages', 'readonly').objectStore('pages').openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return resolve();
        const p = cursor.value;
        if ((!options.kind || p.kind === options.kind) && (!options.branch || (p.branch || 'forever') === options.branch) && (!options.since || p.fetched >= options.since)) {
          const { key, ...rest } = p;
          out.push([key, JSON.stringify(rest)]);
        }
        cursor.continue();
      };
      request.onerror = () => reject(request.error);
    });
    return out.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0).map(x => x[1]);
  }

  /** Downloads the pages read as wowhead-pages.jsonl (the Imports page and tools/wowhead_pages.py merge read it). */
  async function save(options = {}) {
    const text = (await lines(options)).join('\n') + '\n';
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([text], { type: 'application/x-ndjson' }));
    link.download = options.name || 'wowhead-pages.jsonl';
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    return { pages: text.split('\n').length - 1, bytes: text.length };
  }

  /** Downloads only the pages read since the last saveNew() (all, the first time): a long crawl in parts. */
  async function saveNew(options = {}) {
    const since = store.get('savedAt', 0);
    const now = Math.floor(Date.now() / 1000);
    const name = options.name || 'wowhead-pages-' + new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '') + '.jsonl';
    const saved = await save(Object.assign({}, options, { since, name }));
    store.set('savedAt', now);
    return saved;
  }

  // ------------------------------------------------------------------ the link to the tracker
  //
  // Opened from the tracker's Crawl page (The Forge › Crawl), the tab sends every page it reads to that page, which
  // keeps it in the tracker: nothing to save and send by hand. Wowhead's page may not call another address (its
  // policy upgrades every http:// request to https://), but two windows may pass messages: this tab's opener is the
  // tracker page. What is not sent yet waits in IndexedDB (store "meta", "outbox"), so a closed tracker tab or a
  // reload loses nothing: the next link sends it.
  //
  // Loaded by the Chrome extension (tools/wowhead-pages/extension, root.__whcExtension): the extension's own script in
  // this same tab is the other end instead; it sends the pages to the tracker itself.
  const boot = (() => { try { const b = JSON.parse(root.name || ''); return b && typeof b === 'object' ? b : {}; } catch (error) { return {}; } })();
  const viaExtension = !!root.__whcExtension && typeof location !== 'undefined';
  const link = { origin: viaExtension ? location.origin : /^https?:\/\/[\w.:\-\[\]]+$/.test(boot.link || '') ? boot.link : store.get('link', null), sent: 0, last: '', batch: 0, inflight: null, at: 0 };
  if (link.origin && !viaExtension) store.set('link', link.origin);
  /** Where the pages go: this tab (the extension listens in it), or the tracker tab that opened this one. */
  const peer = () => viaExtension ? root : (root.opener && !root.opener.closed ? root.opener : null);
  const outbox = new Set();
  let outboxReady = (async () => {
    await ready;
    for (const key of (await meta.get('outbox')) || []) outbox.add(key);
    // the first link (or the first batch file): everything read so far goes to the tracker too
    if ((link.origin || store.get('autosave', 0)) && !(await meta.get('outboxFilled'))) {
      for (const key of await pages('readonly', s => s.getAllKeys())) outbox.add(key);
      await meta.set('outboxFilled', true);
    }
  })();
  const keepOutbox = () => meta.set('outbox', [...outbox]).catch(() => {});
  const BATCH = 40;
  async function send() {
    await outboxReady;
    const to = peer();
    if (!link.origin || !outbox.size || !to) return;
    if (link.inflight && Date.now() - link.at < 120000) return;   // an answer is awaited (two minutes at most)
    const keys = [...outbox].slice(0, BATCH);
    // these pages only, in one transaction (tx() hands back what .result holds once it completes)
    const records = await pages('readonly', s => { const out = []; for (const k of keys) { const r = s.get(k); r.onsuccess = () => { if (r.result) out.push(r.result); }; } return { get result() { return out; } }; });
    const lines = records.map(p => { const { key, ...rest } = p; return JSON.stringify(rest); });
    link.inflight = ++link.batch; link.at = Date.now(); link.keys = keys;
    to.postMessage({ whc: 'pages', batch: link.inflight, lines }, link.origin);
  }
  if (typeof addEventListener === 'function') addEventListener('message', event => {
    const d = event.data;
    if (event.origin !== link.origin || !d || d.whc !== 'ack' || d.batch !== link.inflight) return;
    for (const key of link.keys || []) outbox.delete(key);
    link.sent += (link.keys || []).length; link.last = new Date().toLocaleTimeString() + ' ' + (d.note || '');
    link.inflight = null; link.keys = null;
    keepOutbox();
    if (outbox.size) send();
  });
  // Batch files instead of a link (a browser that opens no window, like the Claude app's pane): every few minutes what
  // was read since is downloaded as whc-batch-<time>-<n>.jsonl, at most `per` pages a file; a script sends the files
  // to the tracker (tools/wowhead-pages/push.sh). A page leaves the outbox once its file is downloaded.
  let autoTimer = null;
  const MAX_BATCH_BYTES = 4 * 1048576;
  async function saveBatch(per = 300) {
    await outboxReady;
    let files = 0, saved = 0;
    while (outbox.size) {
      const candidates = [...outbox].slice(0, per);
      const records = await pages('readonly', s => { const out = []; for (const k of candidates) { const r = s.get(k); r.onsuccess = () => { if (r.result) out.push(r.result); }; } return { get result() { return out; } }; });
      // at most MAX_BATCH_BYTES a file too: a server takes 8 MB a request by default, and a list page is up to 150 kB
      const lines = [], keys = [];
      let bytes = 0;
      for (const p of records) {
        const { key, ...rest } = p;
        const line = JSON.stringify(rest);
        if (lines.length && bytes + line.length > MAX_BATCH_BYTES) break;
        lines.push(line); keys.push(key); bytes += line.length + 1;
      }
      // a page the store no longer holds leaves the outbox too
      for (const k of candidates) if (!records.some(p => p.key === k)) outbox.delete(k);
      if (!lines.length) continue;
      const text = lines.join('\n') + '\n';
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([text], { type: 'application/x-ndjson' }));
      a.download = 'whc-batch-' + new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '') + '-' + (++files) + '.jsonl';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 120000);
      for (const k of keys) outbox.delete(k);
      saved += lines.length;
      await keepOutbox();
      if (files >= 20) break;   // a large first batch goes in several turns, not twenty downloads at once
    }
    if (saved) note('saved ' + saved + ' pages in ' + files + ' batch file(s)');
    return { files, pages: saved, waiting: outbox.size };
  }
  function autoSave(minutes = 15, per = 300) {
    if (autoTimer) clearInterval(autoTimer);
    autoTimer = null;
    store.set('autosave', minutes > 0 ? minutes : 0);
    if (!(minutes > 0)) return 'batch files off';
    outboxReady = outboxReady.then(async () => {
      if (!(await meta.get('outboxFilled'))) { for (const key of await pages('readonly', s => s.getAllKeys())) outbox.add(key); await meta.set('outboxFilled', true); }
    });
    autoTimer = setInterval(() => { saveBatch(per).catch(error => note('batch file failed: ' + error)); }, minutes * 60000);
    return 'a batch file every ' + minutes + ' min';
  }
  if (store.get('autosave', 0) > 0 && typeof setInterval === 'function') autoSave(store.get('autosave', 0));

  let sender = null;
  if (link.origin && typeof setInterval === 'function') sender = setInterval(() => { send().catch(() => {}); keepOutbox(); }, 15000);

  root.WHC = {
    add, full, prioritize, TIERS, status, send: () => send(), autoSave, saveBatch, lines, save, saveNew, state, extract, PACE,
    log: () => state.log.slice(),
    start: () => { state.note = ''; run(); return 'started'; },
    stop: () => { state.running = false; store.set('run', false); return 'stopping after the request in flight'; },
    // sets the pace by hand; it goes on learning from there. pace(30, true) also forgets the remembered block pace
    pace: (seconds, forget) => { state.pace = pacer(Object.assign({}, state.pace, { gap: Number(seconds) * 1000, clean: 0 }, forget ? { blockedAt: 0 } : {})); store.set('pace', state.pace); return state.pace; },
    clearQueue: async () => { await ready; state.queue = []; await keepQueue(); },
    forget: key => pages('readwrite', s => s.delete(key)),
  };
  // back on the network: no need to wait out the rest of a network error's pause
  if (typeof addEventListener === 'function') addEventListener('online', () => { if (state.pace.errors) state.blockedUntil = Math.min(state.blockedUntil, Date.now() + 5000); });
  // a reload in the middle of a crawl: go on by itself
  ready.then(() => { if (store.get('run', false) && state.queue.length) run(); });
})(typeof window !== 'undefined' ? window : globalThis);
