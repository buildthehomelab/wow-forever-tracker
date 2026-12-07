// node tools/tests/test_wowhead_crawl.mjs
//
// What the browser crawler (tools/wowhead-pages/crawler.js) keeps of a page: the tabs' numbers, the Quick Facts
// lines, never a name or a comment; and how it tells "Wowhead has no such page" from a block.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const crawler = createRequire(import.meta.url)(join(here, '..', 'wowhead-pages', 'crawler.js'));
const html = readFileSync(join(here, 'fixtures', 'wowhead-item.html'), 'utf8');
let passed = 0;
const test = (name, run) => { run(); passed++; console.log('ok   ' + name); };

test('a literal with bare keys, both quotes, escapes and expressions', () => {
  const text = `{a: 1, 'b': "x\\"y", c: [1, -2.5, 'z'], d: WH.f({q: ']'}, [1]), e: function () { return {}; }, f: true, g: "a" + b, h: null,}`;
  const [value, after] = crawler.readLiteral(text + ', next', 0);
  assert.deepEqual(value, { a: 1, b: 'x"y', c: [1, -2.5, 'z'], f: true, h: null });
  assert.equal(after, text.length);
});

test('only numbers are kept of a row', () => {
  assert.deepEqual(crawler.facts({ id: 5, name: 'Text', cost: [0, [[1901, 30]], 'x'], deep: { n: '12', s: 'no' }, on: true }),
    { id: 5, cost: [0, [[1901, 30]], null], deep: { n: 12 }, on: true });
});

const page = crawler.extract('item', 216616, html, 200, 'https://www.wowhead.com/forever/item=216616/fixture-item');

test('a page: its tabs with counts, vendors with stock and cost', () => {
  assert.equal(page.status, 'ok');
  assert.deepEqual(Object.keys(page.tabs).sort(), ['contained-in-object', 'dropped-by', 'reward-from-q', 'sold-by']);
  assert.deepEqual(page.tabs['dropped-by'], { template: 'npc', rows: [
    { classification: 1, id: 939, location: [33], maxlevel: 38, minlevel: 37, react: [-1, -1], type: 7, count: 57, outof: 460 },
    { id: 978, boss: true, count: 27, outof: 490 }] });
  assert.deepEqual(page.tabs['sold-by'].rows, [{ id: 3413, stock: -1, cost: [1500] }, { id: 3414, stock: 2, cost: [0, [[1901, 30]], [[20558, 3]]] }]);
  assert.deepEqual(page.tabs['contained-in-object'].rows, [{ id: 9001, count: 3, outof: 40 }]);   // data: a variable declared earlier
  assert.deepEqual(page.tabs['reward-from-q'].rows, []);
});

test('no name and no comment is kept in the facts the imports read', () => {
  const { full, ...facts } = page;
  const kept = JSON.stringify(facts);
  for (const text of ['Kurzen', 'Vendor', 'Quoted', 'never kept', 'someone', 'Fixture Item', 'Shared Row']) assert.ok(!kept.includes(text), text);
});

test('the whole page: names, text, Quick Facts with their links, every tab row whole, what its links name', () => {
  const full = page.full;
  assert.equal(full.name, 'Fixture Item');
  assert.equal(full.title, 'Fixture Item & Co');
  assert.equal(full.description, 'A fixture "item" for tests.');
  assert.equal(full.info.typeId, 216616);
  assert.equal(full.text, 'Fixture Item\nBind on pickup\nRequires Level 13\nDrops in <Stranglethorn>.');
  assert.deepEqual(full.quick, ['Level: 13', 'Added in patch 1.60.1', 'Requires:', '[url=/forever/quest=77 class=q1]A "Quoted" Name[/url]', 'Sell Price: [money=125]']);
  assert.equal(full.tabs['dropped-by'].rows[1].name, 'Kurzen\'s "Agent"');
  assert.equal(full.tabs['dropped-by'].rows[0].pctstack, '{1: 100}');
  assert.equal(full.tabs['sold-by'].rows[0].name, 'Vendor A');
  assert.equal(full.tabs['contained-in-object'].rows[0].name, 'Shared Row');
  assert.deepEqual(full.links, { 1: { 939: { name_enus: 'Kurzen Elite' } }, 3: { 216616: { name_enus: 'Fixture Item', quality: 3 }, 20558: { name_enus: 'Warsong Mark', quality: 1 } } });
  assert.deepEqual(full.map, { 33: [{ count: 2, coords: [[41.2, 9.4], [42, 10]] }] });
  assert.equal(page.v, crawler.VERSION);
});

test('the comment listview is no tab of the whole page', () => {
  assert.ok(!('comments' in page.full.tabs));
});

test('the whole page keeps each comment: its words, date, rating and replies, never who wrote it', () => {
  const c = 'x var lv_comments0 = [{"id":11,"user":"someone","date":"2026-11-01T10:00:00","rating":3,"body":"Turn it in to [npc=5] at the camp.\\/end",'
    + '"replies":[{"username":"other","creationdate":"2026-11-02T08:00:00","body":"Still true."},{"body":"gone","deleted":1}]},'
    + '{"id":12,"body":"   ","rating":1},{"id":13,"body":"removed","deleted":1},{"id":14,"body":"Starts from a drop.","rating":-1,"date":"2026-11-03"}];';
  assert.deepEqual(crawler.commentsWhole(c), [
    { id: 11, date: '2026-11-01T10:00:00', rating: 3, body: 'Turn it in to [npc=5] at the camp./end', replies: [{ date: '2026-11-02T08:00:00', body: 'Still true.' }] },
    { id: 14, date: '2026-11-03', rating: -1, body: 'Starts from a drop.' }]);
  assert.ok(!JSON.stringify(crawler.commentsWhole(c)).includes('someone'));
  assert.ok(!JSON.stringify(crawler.commentsWhole(c)).includes('other'));
  assert.deepEqual(crawler.commentsWhole('no comments here'), []);
  assert.deepEqual(crawler.whole('<html>' + c + '</html>').comments.map(x => x.id), [11, 14]);
});

test('of a comment only its rating and what it links to, with what the words around the link say it is', () => {
  const c = 'x var lv_comments0 = [{"body":"Turns in to [url=https:\\/\\/www.wowhead.com\\/forever\\/npc=11705\\/rayan]Rayan[\\/url] in Azshara. Quest starts at [npc=249550] up north. The [npc=5] drops it. Also [item=9] is nice.","rating":2,"deleted":0},'
    + '{"body":"no links","rating":5},{"body":"[npc=77] sells it now","rating":-3},{"body":"[npc=6] gone","rating":1,"deleted":1}];';
  assert.deepEqual(crawler.commentLinks(c), [[2, [[2, 1, 11705], [1, 1, 249550], [3, 1, 5], [0, 3, 9]]], [-3, [[4, 1, 77]]]]);
  assert.ok(!JSON.stringify(crawler.commentLinks(c)).includes('Azshara'));
  assert.deepEqual(crawler.commentLinks('no comments here'), []);
});

test('a whole page past FULL_MAX loses the linked names first, then rows past 2000', () => {
  const rows = Array.from({ length: 30000 }, (_, i) => ({ id: i + 1, name: 'Row ' + 'x'.repeat(200) + i }));
  const big = html.replace('var g_mapperData', 'new Listview({template: \'npc\', id: \'big\', data: ' + JSON.stringify(rows) + '});\nvar g_mapperData');
  const full = crawler.whole(big);
  assert.ok(full.cut);
  assert.ok(!('links' in full));
  assert.equal(full.tabs.big.rows.length, 2000);
  assert.equal(full.tabs.big.total, 30000);   // how many Wowhead has, not how many were kept
  assert.ok(JSON.stringify(full).length <= crawler.FULL_MAX);
});

test('the Quick Facts lines, a nested list as its label then its children, link texts removed', () => {
  assert.deepEqual(page.quick, ['Level: 13', 'Added in patch 1.60.1', 'Requires:', '[url=/forever/quest=77]', 'Sell Price: [money=125]']);
});

test('map pins are kept as numbers', () => {
  assert.deepEqual(page.map, { 33: [{ count: 2, coords: [[41.2, 9.4], [42, 10]] }] });
});

test('no such page, another page, a block, and a page it does not understand', () => {
  assert.equal(crawler.extract('item', 5, html, 404, '').status, 'missing');
  assert.equal(crawler.extract('item', 5, html, 200, 'https://www.wowhead.com/forever/items?notFound=5').status, 'missing');
  assert.equal(crawler.extract('item', 5, html, 200, '').status, 'missing');            // the page of item 216616 came back
  assert.deepEqual(crawler.extract('item', 5, '<html>blocked</html>', 405, ''), { kind: 'item', id: 5, v: crawler.VERSION, status: 'blocked', http: 405, bytes: 20 });
  assert.equal(crawler.extract('item', 5, 'short', 200, '').status, 'blocked');
  assert.equal(crawler.extract('item', 5, html.replace('g_pageInfo', 'g_other'), 200, '').status, 'odd');
});

test('a quest series: the quests before and after, 0 for the page itself', () => {
  const quest = '<script>var g_pageInfo = {type: 5, typeId: 20};WH.markup.printHtml("[ul][li]Start: [url=\\/forever\\/npc=7]X[\\/url][\\/li][\\/ul]", "infobox-contents-0");'
    + 'WH.markup.printHtml("[table class=series][tr][td]1.[\\/td][td][url=\\/forever\\/quest=10]A[\\/url][\\/td][\\/tr][tr][td]2.[\\/td][td][b]B[\\/b][\\/td][\\/tr][tr][td]3.[\\/td][td][url=\\/forever\\/quest=30]C[\\/url][\\/td][\\/tr][\\/table]", "x");</script> wowhead ' + 'x'.repeat(6000);
  const record = crawler.extract('quest', 20, quest, 200, '');
  assert.deepEqual(record.series, [10, 0, 30]);
  assert.deepEqual(record.quick, ['Start: [url=/forever/npc=7]']);
  const tip = crawler.quickFacts('WH.markup.printHtml("[ul][li][tooltip name=x1]Consumed when used[\\/tooltip][span tooltip=x1 class=tip]Consumable[\\/span][\\/li][\\/ul]", "infobox-contents-0");');
  assert.deepEqual(tip, ['Consumable']);
});

test('a series step of two quests side by side: the page\'s own one stands for it', () => {
  const rows = crawler.seriesRows('<table class="series"><tr><th>1.</th><td><div><a href="/forever/quest=97246/a">A</a></div></td></tr>'
    + '<tr><th>2.</th><td><div><a href="/forever/quest=97220/b">B</a></div><div><b>Favorite Food</b></div></td></tr>'
    + '<tr><th>3.</th><td><div><a href="/forever/quest=97222/c">C</a></div></td></tr></table>');
  assert.deepEqual(rows, [97246, 0, 97222]);
});

test('a series step of two quests side by side: every quest of each step, as series-steps', () => {
  const table = '<table class="series"><tr><th>1.</th><td><div><a href="/forever/quest=97246/a">A</a></div></td></tr>'
    + '<tr><th>2.</th><td><div><a href="/forever/quest=97220/b">B</a></div><div><b>Favorite Food</b></div></td></tr>'
    + '<tr><th>3.</th><td><div><a href="/forever/quest=97222/c">C</a></div><div><a href="/forever/quest=97223/d">D</a></div></td></tr></table>';
  assert.deepEqual(crawler.seriesSteps(table), [[97246], [0, 97220], [97222, 97223]]);
  // a series of one quest a step says it all: nothing more is kept
  assert.equal(crawler.seriesSteps('<table class="series"><tr><td><a href="/forever/quest=1/a">A</a></td></tr><tr><td><b>B</b></td></tr></table>'), null);
  const box = '<table class="infobox"><tr><th>Series</th></tr><tr><td>' + table + '</td></tr></table>';
  const record = crawler.extract('quest', 97221, '<script>var g_pageInfo = {type: 5, typeId: 97221};</script>' + box + ' wowhead ' + 'x'.repeat(6000), 200, '');
  assert.deepEqual(record.chain, { series: [97246, 0, 97222], 'series-steps': [[97246], [0, 97220], [97222, 97223]] });
});

test('a quest chain: the series table in HTML, and every heading of the infobox that links quests', () => {
  const box = '<table class="infobox"><tr><th id="infobox-quick-facts">Quick Facts</th></tr><tr><td><div id="infobox-contents-0"></div></td></tr>'
    + '<tr><th>Series</th></tr><tr><td><div class="infobox-spacer"></div><table class="series">'
    + '<tr><th>1.</th><td><div><a href="/forever/quest=94885/field-marshals-log">Field Marshal\'s Log</a></div></td></tr>'
    + '<tr><th>2.</th><td><div><b>Saving Marshal Ryan</b></div></td></tr>'
    + '<tr><th>3.</th><td><div><a href="/forever/quest=94890/x">X</a></div></td></tr></table></td></tr>'
    + '<tr><th>Requires Any</th></tr><tr><td><script>WH.markup.printHtml("[ul][li][quest=94880][\\/li][li][url=\\/forever\\/quest=94881]Y[\\/url][\\/li][\\/ul]", "x");</script></td></tr>'
    + '<tr><th>Disables</th></tr><tr><td><script>WH.markup.printHtml("[ul][li][quest=94886][\\/li][\\/ul]", "y");</script></td></tr>'
    + '<tr><th>Screenshots</th></tr><tr><td>none</td></tr></table>';
  const quest = '<script>var g_pageInfo = {type: 5, typeId: 94887};WH.markup.printHtml("[ul][li]Start: [url=\\/forever\\/npc=257558]Demar[\\/url][\\/li][li]Breadcrumb for: [url=\\/forever\\/quest=94899]Z[\\/url][\\/li][\\/ul]", "infobox-contents-0");</script>'
    + box + ' wowhead ' + 'x'.repeat(6000);
  const record = crawler.extract('quest', 94887, quest, 200, '');
  assert.deepEqual(record.series, [94885, 0, 94890]);
  assert.deepEqual(record.chain, { series: [94885, 0, 94890], 'requires-any': [94880, 94881], disables: [94886], 'quick-breadcrumb-for': [94899], breadcrumb: [94899] });
  assert.equal(record.full.chain['requires-any'].title, 'Requires Any');
  assert.equal(record.v, 10);
  // a page without any of it keeps no chain; the series in markup still counts
  const plain = crawler.extract('quest', 5, '<script>var g_pageInfo = {type: 5, typeId: 5};</script> wowhead ' + 'x'.repeat(6000), 200, '');
  assert.equal(plain.chain, undefined);
  assert.deepEqual(crawler.questChain('[table class=series][tr][td][url=\\/quest=1]A[\\/url][\\/td][\\/tr][tr][td][b]B[\\/b][\\/td][\\/tr][\\/table]').series.quests, [1, 0]);
  // a single "Requires" heading
  assert.deepEqual(crawler.questChain('<table class="infobox"><tr><th>Requires</th></tr><tr><td><script>WH.markup.printHtml("[quest=12]");</script></td></tr></table>'), { requires: { title: 'Requires', quests: [12] } });
});

// ------------------------------------------------------------------ the pace
const run = (p, answers) => { const waits = []; for (const a of answers) { const r = crawler.paced(p, a); p = r.p; waits.push(r.wait); } return [p, waits]; };
const pages = n => Array(n).fill('page');

test('clean pages speed it up, step by step, never past the fastest', () => {
  let [p] = run(crawler.pacer(), pages(15));
  assert.equal(p.gap, Math.round(30000 * 0.92));
  [p] = run(p, pages(15 * 60));
  assert.equal(p.gap, crawler.PACE.fastest);
});

test('a block slows it down, waits, and remembers the pace it came at', () => {
  let [p] = run(crawler.pacer({ gap: 12000 }), []);
  let waits;
  [p, waits] = run(p, ['block']);
  assert.deepEqual([p.gap, p.blockedAt, waits[0]], [19200, 12000, 8.5 * 60000]);
  [p, waits] = run(p, ['block']);                       // straight after: twice the wait
  assert.equal(waits[0], 17 * 60000);
  [p] = run(p, pages(15 * 40));                         // then it settles above the remembered pace, not at the fastest
  assert.ok(p.gap >= Math.round(p.blockedAt * crawler.PACE.margin) && p.gap < 19200 * 1.6, String(p.gap));
});

test('the remembered block pace fades after a long clean run at the margin', () => {
  let [p] = run(crawler.pacer({ gap: 14400, blockedAt: 12000 }), pages(crawler.PACE.fadeEvery));
  assert.equal(p.blockedAt, 11400);
});

test('network errors wait longer each time, ease the pace every third, and are no block', () => {
  let [p, waits] = run(crawler.pacer({ gap: 20000 }), ['error', 'error', 'error', 'error']);
  assert.deepEqual(waits, [15000, 30000, 60000, 120000]);
  assert.deepEqual([p.gap, p.blockedAt], [24000, 0]);
  [p, waits] = run(p, Array(10).fill('error'));
  assert.equal(waits.at(-1), crawler.PACE.longestErrorWait);
  [p] = run(p, ['page']);
  assert.equal(p.errors, 0);
});

test('answers: a block, slow down, a network problem, a page', () => {
  assert.equal(crawler.classify(405, 2120, { status: 'blocked' }), 'block');
  assert.equal(crawler.classify(403, 900, { status: 'blocked' }), 'block');
  assert.equal(crawler.classify(429, 100, { status: 'blocked' }), 'slow');
  assert.equal(crawler.classify(502, 100, { status: 'blocked' }), 'error');
  assert.equal(crawler.classify(0, 0, null), 'error');
  assert.equal(crawler.classify(200, 300, { status: 'blocked' }), 'error');   // a cut or foreign answer
  assert.equal(crawler.classify(200, 90000, { status: 'odd' }), 'error');
  assert.equal(crawler.classify(200, 90000, { status: 'ok' }), 'page');
  assert.equal(crawler.classify(404, 9000, { status: 'missing' }), 'page');
});

test('a kept pace outside the limits is brought back inside them', () => {
  assert.equal(crawler.pacer({ gap: 1 }).gap, crawler.PACE.fastest);
  assert.equal(crawler.pacer({ gap: 'x' }).gap, crawler.PACE.start);
  assert.equal(crawler.pacer({ gap: 10 ** 9 }).gap, crawler.PACE.slowest);
});

// ------------------------------------------------------------------ list pages and the whole database
const pad = ' wowhead ' + 'x'.repeat(6000);
const filterInit = 'Filter.init({"page":"npcs","criteria":[{"id":12,"name":"Level"},{"id":37,"options":[[2,">="],[4,"<="]],"name":"ID","num":true}]});';

test('a literal that goes on as an expression is skipped whole', () => {
  const [value] = crawler.readLiteral('{a: 1, extraCols: [].concat(F.x([151], 0)), b: {c: 2}.c, d: 3}', 0);
  assert.deepEqual(value, { a: 1, d: 3 });
});

test('a list page in each of the three ways Wowhead writes one', () => {
  const js = `<script>var listviewitems = [{"id":260166,"name":"Club","quality":2,"source":[4],"sourcemore":[{"n":"Feardred","t":5,"ti":86777}],"dps":40.3,"appearances":{"0":[717884,""]}}];
new Listview({template: 'item', id: 'items', extraCols: [].concat(Filter.cols([151], 0)), note: "8,599 items found (1,000 displayed) - Try filtering", _truncated: 1, data: listviewitems});
new Listview({template: 'generic-model', id: 'itemsgallery', data: listviewitems});</script>` + pad;
  const a = crawler.extractList('items?filter=151;2;200000', js, 200);
  assert.equal(a.status, 'ok'); assert.equal(a.found, 8599); assert.equal(a.truncated, true); assert.equal(a.cr, 151);
  assert.deepEqual(a.rows, [{ id: 260166, quality: 2, source: [4], sourcemore: [{ t: 5, ti: 86777 }], dps: 40.3, appearances: { 0: [717884, null] } }]);   // every number, no name
  const json = `<script>${filterInit}new Listview({"_truncated":1,"note":"15,596 NPCs found (1,000 displayed)","id":"npcs","template":"npc","data":[{"id":263380,"name":"Ghostmaw","minlevel":42,"maxlevel":42,"location":[16591],"react":[-1,-1],"envChange":{"status":"new"}}]});</script>` + pad;
  const b = crawler.extractList('npcs', json, 200);
  assert.deepEqual([b.found, b.truncated, b.cr], [15596, true, 37]);
  assert.deepEqual(b.rows, [{ id: 263380, minlevel: 42, maxlevel: 42, location: [16591], react: [-1, -1], envChange: {} }]);
  const tag = `<script type="application/json" id="data.page.listPage.listviews">[{"id":"objects","template":"object","data":[{"id":105174,"name":"Chest","type":3,"location":[1519]}],"note":"1 object found","totalCount":1}]</script>` + pad;
  const c = crawler.extractList('objects?filter=15:15;2:4;1:200000', tag, 200);
  assert.deepEqual([c.found, c.truncated, c.cr, c.rows], [1, false, 15, [{ id: 105174, type: 3, location: [1519] }]]);
  assert.ok(!JSON.stringify([a, b, c]).match(/Club|Ghostmaw|Chest|Feardred/));
});

test('a list that found nothing, a block, and a page that is no list', () => {
  assert.deepEqual(crawler.extractList('npcs?filter=37:37;2:4;5:9', `<script>${filterInit}</script>` + pad, 200).rows, []);
  assert.equal(crawler.extractList('npcs', 'blocked', 405).status, 'blocked');
  assert.equal(crawler.extractList('npcs', '<p>news</p>' + pad, 200).status, 'odd');
});

test('ranges: the queries, read back', () => {
  assert.equal(crawler.rangeQuery('npcs', 37, 1, 20000), 'npcs?filter=37:37;2:4;1:20000');
  assert.equal(crawler.rangeQuery('npcs', 37, 400001, 2147483647), 'npcs?filter=37;2;400001');
  assert.deepEqual(crawler.parseQuery('npcs?filter=37:37;2:4;1:20000'), { list: 'npcs', cr: 37, lo: 1, hi: 20000 });
  assert.deepEqual(crawler.parseQuery('npcs?filter=37;2;400001'), { list: 'npcs', cr: 37, lo: 400001, hi: 2147483647 });
  assert.deepEqual(crawler.parseQuery('npcs'), { list: 'npcs', cr: null, lo: null, hi: null });
  assert.equal(crawler.parseQuery('npcs?filter=1;1;1'), null);
});

test('a cut list is split into ranges that cover it, a whole one is not', () => {
  const bare = crawler.splitList({ query: 'npcs', truncated: true, found: 15596, cr: 37, rows: [] });
  assert.equal(bare.length, 21);                                   // 20 ranges of 1..400000, and 400001 up
  assert.equal(bare[0], 'npcs?filter=37:37;2:4;1:20000');
  assert.equal(bare[19], 'npcs?filter=37:37;2:4;380001:400000');
  assert.equal(bare[20], 'npcs?filter=37;2;400001');
  const part = crawler.splitList({ query: 'npcs?filter=37:37;2:4;1:20000', truncated: true, found: 1500, cr: 37, rows: [] });
  assert.deepEqual(part, ['npcs?filter=37:37;2:4;1:10000', 'npcs?filter=37:37;2:4;10001:20000']);
  const tail = crawler.splitList({ query: 'npcs?filter=37;2;400001', truncated: true, found: 1200, cr: 37, rows: [{ id: 400500 }, { id: 401000 }] });
  assert.deepEqual(tail, ['npcs?filter=37:37;2:4;400001:400500', 'npcs?filter=37:37;2:4;400501:401000', 'npcs?filter=37;2;401001']);
  assert.deepEqual(crawler.splitList({ query: 'npcs?filter=37:37;2:4;1:20000', truncated: false, found: 10, rows: [] }), []);
  assert.deepEqual(crawler.splitList({ query: 'npcs?filter=37:37;2:4;7:7', truncated: true, found: 1001, cr: 37, rows: [] }), []);
});

test('the pages a whole list names: all npcs, items only for what their page adds, Classic only the shared ids', () => {
  const npcs = { query: 'npcs?filter=37:37;2:4;1:9', status: 'ok', truncated: false, rows: [{ id: 1 }, { id: 2 }, { id: 3 }] };
  assert.deepEqual(crawler.detailsOf(npcs), { kind: 'npc', ids: [1, 2, 3] });
  assert.deepEqual(crawler.detailsOf(npcs, new Set([2])), { kind: 'npc', ids: [2] });
  const items = { query: 'items?filter=151:151;2:4;1:9', status: 'ok', truncated: false, rows: [{ id: 1, source: [2] }, { id: 2, source: [5, 16] }, { id: 3 }, { id: 4, source: [1, 4] }] };
  assert.deepEqual(crawler.detailsOf(items), { kind: 'item', ids: [2] });
  assert.deepEqual(crawler.detailsOf(Object.assign({}, npcs, { truncated: true })), []);
});

test('a Classic page is asked only when the Forever page lacks loot counts', () => {
  assert.equal(crawler.richEnough(null), false);
  assert.equal(crawler.richEnough({ kind: 'npc', status: 'ok', tabs: { drops: { rows: [{ id: 5, count: 3, outof: 20 }] } } }), false);
  assert.equal(crawler.richEnough({ kind: 'npc', status: 'ok', tabs: { drops: { rows: [{ id: 5, count: 30, outof: 200 }] } } }), true);
  assert.equal(crawler.richEnough({ kind: 'quest', status: 'ok', tabs: {} }), true);
  assert.equal(crawler.richEnough({ kind: 'npc', status: 'missing' }), false);
});

test('queue keys: Forever without a branch, Classic and lists with one', () => {
  assert.deepEqual(crawler.parseKey('item:123'), { branch: 'forever', kind: 'item', id: 123, path: '/forever/item=123' });
  assert.deepEqual(crawler.parseKey('classic/npc:7'), { branch: 'classic', kind: 'npc', id: 7, path: '/classic/npc=7' });
  assert.deepEqual(crawler.parseKey('classic/list:npcs?filter=37;2;1'), { branch: 'classic', kind: 'list', query: 'npcs?filter=37;2;1', path: '/classic/npcs?filter=37;2;1' });
  assert.equal(crawler.parseKey('item:0'), null);
  assert.equal(crawler.keyOf('forever', 'npc', 7), 'npc:7');
  assert.equal(crawler.keyOf('classic', 'list', 'npcs'), 'classic/list:npcs');
});

test('an npc page: its drops with every number, the per-mode and per-season counts too, no name', () => {
  const npc = `<script>var g_pageInfo = {type: 1, typeId: 250484};
new Listview({template: 'item', id: 'drops', _totalCount: 995, data: [{"id":818,"name":"Tigerseye","classs":7,"flags2":-2147459072,"count":27,"outof":995,"modes":{"0":{"count":27,"outof":995},"mode":[1]},"itemSeasonPhaseData":{"0":{"0":{"count":27}}},"envChange":{"labels":[]},"stack":[1,1]}]});
new Listview({template: 'item', id: 'sells', data: [{"id":12844,"avail":-1,"cost":[[0,[],[[22484,15]]]]}]});</script>` + pad;
  const record = crawler.extract('npc', 250484, npc, 200, '');
  assert.deepEqual(record.tabs.drops, { template: 'item', rows: [{ id: 818, classs: 7, flags2: -2147459072, count: 27, outof: 995,
    modes: { 0: { count: 27, outof: 995 }, mode: [1] }, itemSeasonPhaseData: { 0: { 0: { count: 27 } } }, envChange: { labels: [] }, stack: [1, 1] }], total: 995 });
  assert.deepEqual(record.tabs.sells.rows, [{ id: 12844, avail: -1, cost: [[0, [], [[22484, 15]]]] }]);
});

test('a range with nothing in it: Wowhead shows its whole list instead, the page is read as empty', () => {
  const whole = `<script type="application/json" id="data.page.listPage.listviews">[{"id":"objects","template":"object","data":[{"id":31},{"id":716529}],"note":"5,127 objects found (1,000 displayed)","totalCount":5127,"_truncated":true}]</script>` + pad;
  const empty = crawler.extractList('objects?filter=15;2;800001', whole, 200);
  assert.deepEqual([empty.rows, empty.found, empty.truncated], [[], 0, false]);
  assert.deepEqual(crawler.splitList(empty), []);
  const inside = crawler.extractList('objects?filter=15:15;2:4;1:800000', whole, 200);   // every row in the range: the list as it is
  assert.deepEqual([inside.rows.length, inside.found, inside.truncated], [2, 5127, true]);
});

test('what a gap\'s page names is read soon: its creatures, vendors and chests, not a world drop\'s, a quest\'s giver and ender', () => {
  const item = { kind: 'item', status: 'ok', tabs: {
    'dropped-by': { rows: [{ id: 939 }, { id: 978 }] }, 'sold-by': { rows: [{ id: 3413 }] },
    'contained-in-object': { rows: [{ id: 2843 }] }, 'reward-from-q': { rows: [{ id: 77 }] } } };
  assert.deepEqual(crawler.namedBy(item), ['npc:939', 'npc:978', 'npc:3413', 'object:2843']);
  const world = { kind: 'item', status: 'ok', tabs: { 'dropped-by': { rows: [{ id: 1 }], total: 40 }, 'sold-by': { rows: [{ id: 5 }] } } };
  assert.deepEqual(crawler.namedBy(world), ['npc:5']);
  const quest = { kind: 'quest', status: 'ok', quick: ['Level: 12', 'Start: [url=/forever/npc=253812]', 'End: [url=/forever/object=180001] [url=/forever/npc=7]'] };
  assert.deepEqual(crawler.namedBy(quest), ['npc:253812', 'object:180001', 'npc:7']);
  assert.deepEqual(crawler.namedBy({ kind: 'item', status: 'missing' }), []);
  // a page without a Dropped by tab (item 842, a mount nobody gets): nothing named, no error
  assert.deepEqual(crawler.namedBy({ kind: 'item', status: 'ok', tabs: { 'same-model-as': { rows: [{ id: 1 }] } } }), []);
  assert.deepEqual(crawler.namedBy({ kind: 'item', status: 'ok' }), []);
});

test('the queue is in value order: a page goes after every page worth as much or more', () => {
  const T = crawler.TIERS;
  assert.equal(crawler.defaultTier('list:npcs'), T.list);
  assert.equal(crawler.defaultTier('classic/list:npcs'), T.list);
  assert.equal(crawler.defaultTier('npc:7'), T.bulk);
  assert.equal(crawler.defaultTier('classic/npc:7'), T.classic);
  const tiers = { 'quest:1': T.gap, 'item:5': T.gap, 'item:6': T.gapOther, 'npc:9': T.missing };
  const queue = ['list:npcs', 'quest:1', 'item:5', 'item:6', 'npc:9', 'npc:7', 'object:2', 'classic/npc:7'];
  assert.equal(crawler.insertAt(queue, tiers, T.named), 3);       // after the gaps, before the items that lack a source
  assert.equal(crawler.insertAt(queue, tiers, T.namedOther), 4);  // what those name, before the missing data
  assert.equal(crawler.insertAt(queue, tiers, T.missing), 5);
  assert.equal(crawler.insertAt(queue, tiers, T.bulk), 7);        // a Forever page before the Classic ones
  assert.equal(crawler.insertAt(queue, tiers, T.classic), 8);
  assert.equal(crawler.insertAt(queue, tiers, T.list), 1);
});

test('a crawl kept before the items that lack a source came first is put in the new order', () => {
  const T = crawler.TIERS;
  const kept = { 'item:5': 1, 'npc:9': 3, 'npc:8': 3, 'item:6': 4, 'npc:4': 5, 'npc:7': 6 };
  const tiers = crawler.retier(kept);
  assert.deepEqual(tiers, { 'item:5': T.gap, 'npc:9': T.missing, 'npc:8': T.missing, 'item:6': T.gapOther, 'npc:4': T.namedOther, 'npc:7': T.bulk });
  assert.deepEqual(crawler.sortQueue(['list:items', 'item:5', 'npc:9', 'npc:8', 'item:6', 'npc:4', 'npc:7', 'classic/npc:1'], tiers),
    ['list:items', 'item:5', 'item:6', 'npc:4', 'npc:9', 'npc:8', 'npc:7', 'classic/npc:1']);
});

test('what a later release phase needs comes after the items that lack a source, before the missing data', () => {
  const T = crawler.TIERS;
  assert.ok(T.namedOther < T.later && T.later < T.missing);
  const tiers = { 'item:6': T.gapOther, 'npc:4': T.namedOther, 'npc:9': T.missing };
  assert.equal(crawler.insertAt(['item:6', 'npc:4', 'npc:9', 'npc:7'], tiers, T.later), 2);
  assert.equal(crawler.namedTier(T.later), null);
});

test('what a page names is worth the tier after its own, for the gaps only', () => {
  const T = crawler.TIERS;
  assert.equal(crawler.namedTier(T.gap), T.named);
  assert.equal(crawler.namedTier(T.gapOther), T.namedOther);
  assert.equal(crawler.namedTier(T.missing), null);
  assert.equal(crawler.namedTier(T.bulk), null);
});

test('a creature page keeps its model display ids, numbers only', () => {
  assert.deepEqual(crawler.models('<script>WH.ModelViewer.show({ displayId = 140708 })</script><a data-mv-display-id="140708"></a><a data-mv-display-id="5435">'), [140708, 5435]);
  assert.deepEqual(crawler.models('<p>no model</p>'), []);
  assert.ok(crawler.TIERS.wanted < crawler.TIERS.list);   // pages asked for by hand come first, before the lists of a whole crawl
  const tiers = { 'list:npcs': crawler.TIERS.list, 'list:items': crawler.TIERS.list, 'item:5': crawler.TIERS.gap };
  assert.equal(crawler.insertAt(['list:npcs', 'list:items', 'item:5'], tiers, crawler.TIERS.wanted), 0);
});

test('a list part queued first goes after the pages asked for by hand, not before them', () => {
  const T = crawler.TIERS;
  const tiers = { 'npc:247195': T.wanted, 'npc:247198': T.wanted, 'item:5': T.gap };
  assert.equal(crawler.headAfterWanted(['npc:247195', 'npc:247198', 'list:npcs', 'item:5'], tiers), 2);
  assert.equal(crawler.headAfterWanted(['list:npcs', 'item:5'], tiers), 0);
  assert.equal(crawler.headAfterWanted([], tiers), 0);
});

// a made-up guide in the two forms a guide's table comes in: Wowhead markup in a script (its slashes escaped, as the
// page's JSON writes them) and HTML
const guideMarkup = pad + `<script>WH.markup.printHtml("[h3 toc=\\"Alchemy\\"]Alchemy[\\/h3]\\r\\n[table class=grid]\\r\\n`
  + `[tr background=black][td][b]Item[\\/b][\\/td][td][b]Hand In Zone[\\/b][\\/td][td][b]Level[\\/b][\\/td][\\/tr]\\r\\n`
  + `[tr][td][item=264019][\\/td][td]Wetlands[\\/td][td]Journeyman[\\/td][\\/tr]\\r\\n`
  + `[tr][td][item=264081][\\/td][td]Tanaris[\\/td][td]Expert[\\/td][\\/tr]\\r\\n`
  + `[tr][td][item=264160][\\/td][td]Winterspring[\\/td][td] Artisan [\\/td][\\/tr]\\r\\n`
  + `[tr][td][item=264081][\\/td][td]Tanaris[\\/td][\\/tr]\\r\\n[\\/table]", "guide-body");</script> a guide`;
const guideHtml = pad + '<div class="guide"><table><tr><td><a href="https://www.wowhead.com/forever/item=264020/x">A writ</a></td><td>Kixxle</td><td>Expert</td></tr>'
  + '<tr><td><a href="/forever/item=5">No tier</a></td><td>Someone</td></tr></table></div>';

test('a guide: the items its tables link to, each with the tier its row names; its text in full only', () => {
  const query = 'professions/craftsmans-writs-overview-recipes-rewards';
  const { full, ...record } = crawler.extractGuide(query, guideMarkup, 200, '');
  assert.deepEqual(record, { kind: 'guide', query, v: crawler.VERSION, status: 'ok',
    rows: [{ id: 264019, tier: 1 }, { id: 264081, tier: 2 }, { id: 264160, tier: 3 }] });
  assert.deepEqual(crawler.extractGuide(query, guideHtml, 200, '').rows, [{ id: 5 }, { id: 264020, tier: 2 }]);
  assert.ok(!JSON.stringify(record).match(/Wetlands|Alchemy|Journeyman/));
  assert.equal(full.url, 'https://www.wowhead.com/forever/guide/' + query);
  assert.ok(full.text.startsWith('### Alchemy\n') && full.text.includes('| item 264019 | Wetlands | Journeyman'), full.text);
  assert.ok(full.markup.startsWith('[h3 toc="Alchemy"]Alchemy[/h3]'));
  assert.equal(crawler.extractGuide(query, 'short', 405, '').status, 'blocked');
  assert.equal(crawler.extractGuide(query, guideHtml, 404, '').status, 'missing');
  assert.equal(crawler.extractGuide(query, pad.replace('wowhead', 'wowhead page'), 200, '').status, 'odd');
  assert.deepEqual(crawler.parseKey('guide:' + query), { branch: 'forever', kind: 'guide', query, path: '/forever/guide/' + query });
  assert.equal(crawler.parseKey('guide:../admin'), null);
  assert.equal(crawler.parseKey('guide:a//b'), null);
});

// a made-up dungeon guide as Wowhead writes one: its title, the body as markup in printHtml(..., "guide-body"), the
// names its links show (WH.Gatherer.addData), and links to other guides
const dungeonGuide = pad + '<head><meta property="og:title" content="The Drowned City Dungeon Overview - WoW Forever">'
  + '<meta name="description" content="How to reach The Drowned City."></head><h1 class="heading-size-1">The Drowned City &amp; Its Bosses</h1>'
  + '<script>WH.Gatherer.addData(1, 12, {"247195":{"name_enus":"Tidelord Vashj"}}); WH.Gatherer.addData(3, 12, {"264500":{"name_enus":"Kelp Band","quality":3}});</script>'
  + `<script>WH.markup.printHtml("[h2 toc=\\"Bosses\\"]Bosses[\\/h2]\\r\\n[npc=247195] summons [b]adds[\\/b] at 50%.[ul][li]Kill the [npc=247196] first.[\\/li][li]Interrupt [spell=12345].[\\/li][\\/ul]`
  + `\\r\\n[table][tr][td][item=264500][\\/td][td]Ring[\\/td][\\/tr][\\/table] See [url=\\/forever\\/guide\\/kroldok-stronghold-dungeon-overview-location-rewards]the next one[\\/url].", "guide-body", {allow: 30});</script>`
  + '<a href="/forever/guide/dungeons/overview">all dungeons</a> <a href="https://www.wowhead.com/forever/guide/kroldok-stronghold-dungeon-overview-location-rewards?x=1">again</a>';

test('a dungeon guide: its words, names and address in full, its items in the record', () => {
  const query = 'the-drowned-city-dungeon-overview-location-rewards';
  const record = crawler.extractGuide(query, dungeonGuide, 200, '');
  assert.equal(record.status, 'ok');
  assert.deepEqual(record.rows, [{ id: 264500 }]);
  assert.equal(record.full.url, 'https://www.wowhead.com/forever/guide/' + query);
  assert.equal(record.full.name, 'The Drowned City & Its Bosses');
  assert.equal(record.full.title, 'The Drowned City Dungeon Overview - WoW Forever');
  assert.equal(record.full.description, 'How to reach The Drowned City.');
  assert.equal(record.full.text, '## Bosses\n\nTidelord Vashj (npc 247195) summons adds at 50%.\n- Kill the npc 247196 first.\n- Interrupt spell 12345.\n\n| Kelp Band (item 264500) | Ring\nSee the next one.');
  assert.deepEqual(record.full.links[1], { 247195: { name_enus: 'Tidelord Vashj' } });
  assert.deepEqual(record.full.guides, ['kroldok-stronghold-dungeon-overview-location-rewards', 'dungeons/overview']);
  // a page without a guide body still has its address and title
  const bare = crawler.extractGuide(query, pad + '<meta property="og:title" content="A guide">', 200, '');
  assert.deepEqual(bare.full, { url: 'https://www.wowhead.com/forever/guide/' + query, name: 'A guide', title: 'A guide' });
  // a body already written out as HTML
  const written = crawler.extractGuide(query, pad + '<div id="guide-body" class="x"><h2>Bosses</h2><div>Kill <b>the adds</b> first.</div></div><div>after</div>', 200, '');
  assert.equal(written.full.text, 'Bosses\nKill the adds first.');
  assert.equal(written.full.markup, undefined);
});

test('a guide index: every guide it links to, once, and its key', () => {
  const index = pad + '<h1>Dungeon Guides</h1><a href="/forever/guide/the-drowned-city-dungeon-overview-location-rewards">A</a>'
    + '<a href="https://www.wowhead.com/forever/guide/hall-of-thanes-dungeon-overview-location-rewards">B</a>'
    + '<script>var x = "\\/forever\\/guide\\/ruins-of-lordaeron-dungeon-overview-location-rewards";</script>'
    + '<a href="/forever/guide/the-drowned-city-dungeon-overview-location-rewards#bosses">A again</a><a href="/classic/guide/not-forever">C</a>';
  const record = crawler.extractGuideIndex('dungeons', index, 200, '');
  assert.equal(record.kind, 'guides');
  assert.equal(record.status, 'ok');
  assert.deepEqual(record.guides, ['the-drowned-city-dungeon-overview-location-rewards', 'hall-of-thanes-dungeon-overview-location-rewards', 'ruins-of-lordaeron-dungeon-overview-location-rewards']);
  assert.equal(record.full.url, 'https://www.wowhead.com/forever/guides/dungeons');
  assert.equal(record.full.name, 'Dungeon Guides');
  assert.equal(crawler.extractGuideIndex('dungeons', pad, 200, '').status, 'odd');
  assert.equal(crawler.extractGuideIndex('dungeons', 'short', 405, '').status, 'blocked');
  assert.equal(crawler.extractGuideIndex('dungeons', index, 404, '').status, 'missing');
  assert.deepEqual(crawler.parseKey('guides:dungeons'), { branch: 'forever', kind: 'guides', query: 'dungeons', path: '/forever/guides/dungeons' });
  assert.equal(crawler.parseKey('guides:../x'), null);
});

// an npc page's Gains section as the tracker's answers table shows it in the page text (2026-11-28: Skeletal Terror,
// Cenarion Hold's Anubisath, Southshore's Booty Bay "Normal" label, Everlook's -25, a Guides heading after it)
const gains = (body) => '<html><head></head><body> wowhead ' + 'x'.repeat(6000) + '<script>var g_pageInfo = {type: 1, typeId: 15537, name: "Anubisath Warrior"};</script>'
  + '<div class="text"><h1>Anubisath Warrior</h1>This NPC can be found in <a href="/forever/zone=3428">Ahn\'Qiraj</a>.<h2 class="heading-size-3">Gains</h2>'
  + '<div>After killing this NPC you will gain:</div>' + body + '<h2 class="heading-size-3">Related</h2><div>10 reputation with nobody</div></div></body></html>';
const rep = (value, id, name, stops) => `<div><span>${value} reputation with <a href="/forever/faction=${id}/x-y" class="q1">${name}</a>${stops ? ` (stops at ${stops})` : ''}</span></div>`;

test('what a kill gives: faction, value and the standing it stops at, numbers in the record, names in the whole page', () => {
  const html = gains(rep(5, 529, 'Argent Dawn', 'Friendly') + rep('1,000', 59, 'Thorium Brotherhood') + rep(-25, 577, 'Everlook'));
  const page = crawler.extract('npc', 15537, html, 200, '');
  assert.deepEqual(page.reputation, [{ faction: 529, value: 5, until: 4 }, { faction: 59, value: 1000 }, { faction: 577, value: -25 }]);
  assert.deepEqual(page.full.reputation[0], { faction: 529, value: 5, until: 4, name: 'Argent Dawn' });
  assert.ok(!JSON.stringify({ ...page, full: null }).includes('Argent'));
  assert.equal(crawler.extract('item', 15537, html, 200, '').reputation, undefined);   // an item page has no kill
  assert.deepEqual(crawler.extract('npc', 15537, gains(''), 200, '').reputation, undefined);
});

test('what a kill gives in each version of the creature: 40 and 20 Player, Seasonal, SoM, Normal', () => {
  const html = gains('<div><b>40 Player</b><ul><li>' + rep(5, 609, 'Cenarion Circle') + '</li><li>' + rep(100, 910, 'Brood of Nozdormu', 'Hated') + '</li></ul></div>'
    + '<div><b>20 Player</b>' + rep(5, 609, 'Cenarion Circle') + '</div><div><b>SoM 20 Player</b>' + rep(5, 609, 'Cenarion Circle') + '</div>'
    + '<div><b>Seasonal 40 Player</b>' + rep(5, 609, 'Cenarion Circle') + '</div><div><b>Normal</b>' + rep(5, 529, 'Argent Dawn', 'Honored') + '</div>');
  assert.deepEqual(crawler.extract('npc', 15537, html, 200, '').reputation, [
    { faction: 609, value: 5, players: 40 }, { faction: 910, value: 100, until: 0, players: 40 }, { faction: 609, value: 5, players: 20 },
    { faction: 609, value: 5, mode: 2, players: 20 }, { faction: 609, value: 5, mode: 1, players: 40 }, { faction: 529, value: 5, until: 5 }]);
  // a label in a block of its own, and a name without a link (faction 0: the importer finds it by name)
  const own = crawler.reputation(gains('<h4>Seasonal 40 Player</h4><div>15 reputation with Argent Dawn (stops at Revered)</div><p>Guides</p><div>5 reputation with x</div>'));
  assert.deepEqual(own, [{ faction: 0, value: 15, until: 6, mode: 1, players: 40, label: 'Seasonal 40 Player', name: 'Argent Dawn' }]);
  assert.equal(crawler.VERSION >= 6, true);
});

console.log(passed + ' tests passed');
