"""Where each quest stands among others, the server against Wowhead (tools/tracker.py quest_chain_checks).

Wowhead's quest page shows, beside its Quick Facts, the quest's series (the quests before and after it, in order),
the quests it requires ("Requires": every one of them; "Requires Any": one of them), the quests it closes ("Disables":
an exclusive group) and the quest it is a breadcrumb for. The crawler keeps them since record v8 as a page's chain:
{heading key: [quest...]}, the series with 0 for the page's own quest (tools/wowhead-pages/crawler.js questChain).
A step of the series may hold two or more quests side by side (often the same quest for other races or classes): the
series keeps one a step, 'series-steps' (record v10) every quest of each step. A step's quests before or after this
one count only when the server has them and the same character could take them (their races and classes overlap):
Wowhead puts a Night Elf hunter's quest in the series of a quest only the new races take, and hidden quests the server
lacks.

The server says the same in quest_template_addon: PrevQuestID (a quest to have done; below 0, one to have in the log),
NextQuestID (the quest this one opens), ExclusiveGroup (above 0: one quest of the group closes the others) and
BreadcrumbForQuestId. Who starts a quest is creature_queststarter, gameobject_queststarter or an item (the client's
ItemSparse.StartQuestID).

compare() is pure: it takes what both sides say and gives the findings, one row a quest, and the values Wowhead
states plainly enough to be written by an import card (fix_prev, fix_breadcrumb). A report: nothing is changed here.
"""

# the record version of the crawler that keeps a quest's chain: a page read before it says nothing of it
CHAIN_V = 8
# a start item whose best drop chance is below this (percent) gates its quests behind luck
RARE_CHANCE = 2.0


def _quests(value):
    return [int(q) for q in value if isinstance(q, (int, float)) and int(q) >= 0] if isinstance(value, list) else []


def wowhead_chain(quest, chain):
    """A page's chain as sets: {'requires', 'any', 'disables', 'breadcrumb', 'opens'} and the series' 'prev' and
    'next' (0 when none), 'in_log' the quests to have in the log ("Requires In Progress"). The headings are Wowhead's
    own words; any that names a requirement, a breadcrumb or what it opens ("Unlocks", "Unlocks On Accept") counts as
    such; "Storyline" (the zone's story, not this quest's chain) does not."""
    out = {'requires': set(), 'any': set(), 'in_log': set(), 'disables': set(), 'breadcrumb': set(), 'opens': set(), 'prev': 0,
           'next': 0, 'series': [], 'prev_all': set(), 'next_all': set(), 'beside': set()}
    for key, value in (chain or {}).items():
        if key == 'series-steps':
            continue
        ids = _quests(value)
        if key == 'series':
            steps = [quest if q == 0 else q for q in ids]
            out['series'] = steps
            if quest in steps:
                at = steps.index(quest)
                out['prev'] = steps[at - 1] if at > 0 else 0
                out['next'] = steps[at + 1] if at + 1 < len(steps) else 0
            continue
        ids = {q for q in ids if q and q != quest}
        words = key.replace('quick-', '')
        if 'breadcrumb' in words:
            out['breadcrumb'] |= ids
        elif 'requires' in words and 'progress' in words:   # "Requires In Progress": a quest to have in the log
            out['in_log'] |= ids
        elif 'requires' in words or 'prerequisite' in words or 'previous' in words:
            out['any' if ('any' in words or 'one' in words) else 'requires'] |= ids
        elif 'disables' in words or 'exclusive' in words or 'closes' in words:
            out['disables'] |= ids
        elif 'opens' in words or 'enables' in words or 'leads' in words or 'unlocks' in words:
            out['opens'] |= ids
    # every quest of the steps around this one ('series-steps', record v10), else the one the series keeps a step
    steps = [[quest if q == 0 else q for q in _quests(step)] for step in (chain or {}).get('series-steps') or [] if isinstance(step, list)]
    at = next((i for i, step in enumerate(steps) if quest in step), None)
    if at is not None:
        out['prev_all'] = set(steps[at - 1]) if at > 0 else set()
        out['next_all'] = set(steps[at + 1]) if at + 1 < len(steps) else set()
        out['beside'] = set(steps[at]) - {quest}
    else:
        out['prev_all'] = {out['prev']} if out['prev'] else set()
        out['next_all'] = {out['next']} if out['next'] else set()
    return out


ALL = (1 << 64) - 1


def _overlap(a, b):
    """True when masks a and b (AllowableRaces, AllowableClasses; 0 or all bits: anyone) share a bit."""
    a, b = (a or ALL) & ALL, (b or ALL) & ALL
    return bool(a & b)


def same_player(players, a, b):
    """True when one character may take both quests a and b: players {quest: (races, classes)}; unknown counts."""
    if a not in players or b not in players:
        return True
    (ra, ca), (rb, cb) = players[a], players[b]
    return _overlap(ra, rb) and _overlap(ca, cb)


def replaced_copies(quests, names, starters, players, new_from):
    """{original quest: its later copy} for the original game's quests given again under a new id: a quest below
    `new_from` (the original game's ids, baseline.NEW_FROM['quest']) whose starters stand nowhere, while a quest at or
    above it with the same title, that the same character may take, has starters that stand in the world. The copies
    may be Classic Era's own (1.15) as well as Forever's. Live Forever runs Tier 0.5 through such copies
    (84155-84215 from Deliana 230319 and Mokvar 230317; 8905-9032 from the old Deliana 16013 and Mokvar 16012 stand
    nowhere): the Classic quest is no gap, and nothing about its chain matters.

    quests: the server's quest ids. names: {quest: title}. starters: {quest: spawned} as compare() takes it. players:
    {quest: (races, classes)}."""
    title = lambda q: ' '.join(str(names.get(q) or '').lower().split())
    live = {}
    for q in quests:
        if q >= new_from and starters.get(q) and title(q):
            live.setdefault(title(q), []).append(q)
    out = {}
    for q in quests:
        if q < new_from and not starters.get(q) and title(q):
            copies = [c for c in live.get(title(q), ()) if same_player(players, q, c)]
            if copies:
                out[q] = min(copies)
    return out


def compare(quests, addon, pages, starters, item_starts, item_sources, names=None, visible=None, players=None, replaced=None):
    """The findings: a row a quest, (quest, name, issues, prev, next, group, breadcrumb, wh_requires, wh_series_prev,
    wh_series_next, wh_disables, wh_breadcrumb, start_items, item_chance, fix_prev, fix_breadcrumb, note).

    quests: the server's quest ids (quest_template). addon: {quest: (PrevQuestID, NextQuestID, ExclusiveGroup,
    BreadcrumbForQuestId)}, the rows quest_template_addon has. pages: {quest: chain} of the Wowhead pages read with it
    (record v8 or later; {} when the page has none). starters: {quest: spawned} for the quests a creature or object
    starts, spawned True when one of them stands in the world. item_starts: {quest: [item...]}. item_sources: {item:
    best drop chance in percent, None when no loot, vendor or quest gives it}. visible: the quests whose Wowhead page
    names who starts them: a quest nobody starts is a finding only among them (the server and Wowhead keep many that
    scripts, spells or nothing give, placeholders and hidden tracking quests among them). players: {quest: (races,
    classes)} (AllowableRaces, AllowableClasses): a series step's quest another character takes says nothing.
    replaced: {quest: its Forever copy} (replaced_copies): left out, no finding.
    """
    names = names or {}
    players = players or {}
    groups = {}
    for q, row in addon.items():
        if row[2]:
            groups.setdefault(row[2], set()).add(q)
    # a gate the server keeps on the quest before: its NextQuestID opens this one (with a negative ExclusiveGroup,
    # once every quest of the group is done: each names this one as its NextQuestID)
    opened_by = {}
    for q, row in addon.items():
        if row[1] > 0:
            opened_by.setdefault(row[1], set()).add(q)
    item_started_only = {q for q in item_starts if q not in starters}
    counts = {}
    out = []
    replaced = replaced or {}
    for quest in sorted(quests):
        if quest in replaced:
            continue
        prev, nxt, group, crumb = addon.get(quest, (0, 0, 0, 0))
        has_row = quest in addon
        page = pages.get(quest)
        wh = wowhead_chain(quest, page) if page is not None else None
        issues, notes = [], []
        fix_prev = fix_crumb = None
        if wh is not None:
            explicit = wh['requires'] | wh['any'] | wh['in_log']
            # the series' step before this one: its quests the server has and this quest's character may take (a
            # hidden quest Wowhead lists that the server lacks gates nothing here)
            series_prev = {q for q in wh['prev_all'] if q in quests and same_player(players, quest, q)}
            series_next = {q for q in wh['next_all'] if q in quests and same_player(players, quest, q)}
            wanted = explicit or series_prev
            # a quest side by side with this one in its series: Wowhead gives no order between them
            if prev and not explicit and abs(prev) in wh['beside']:
                pass
            elif prev and abs(prev) not in wanted:
                # a page that shows no chain at all says nothing of what comes before: only one that shows some does,
                # and a series whose step before holds other characters' quests only says nothing either
                if wanted or (page and not (wh['prev_all'] - series_prev)):
                    issues.append('prev' if wanted else 'prev_extra')
                    notes.append(f'PrevQuestID {prev}, Wowhead ' + (f'requires {sorted(wanted)}' if wanted else 'names no quest before it'))
            elif not prev and wanted and not (opened_by.get(quest, set()) & (wanted - wh['in_log'])):
                issues.append('prev_missing')
                notes.append(f'no PrevQuestID, Wowhead ' + (f'requires {sorted(explicit)}' if explicit else f'has {sorted(series_prev)} before it in its series'))
            plain = wh['requires'] | wh['in_log']
            if len(plain) == 1 and not wh['any'] and has_row:
                one = next(iter(plain))
                # below 0: to have in the log. A server that waits for it in the log where Wowhead only says
                # "Requires" is left as it is; one that waits for it done where Wowhead says "In Progress" is not
                want = -one if wh['in_log'] else one
                gated = not wh['in_log'] and one in opened_by.get(quest, set())   # the quest before opens it already
                if not gated and ((prev != want) if wh['in_log'] else (abs(prev) != one)):
                    fix_prev = want
                    if prev and abs(prev) == one:
                        issues.append('prev')
                        notes.append(f'PrevQuestID {prev}, Wowhead requires {one} in progress (in the log)')
            # the quest NextQuestID opens: what its page says comes before it (None: no page read)
            next_before = _before(nxt, pages[nxt]) if nxt and pages.get(nxt) is not None else None
            # a gate Wowhead says nothing of on either side (no quest after this one, none before that one: the cloth
            # donations, the war effort turn-ins) is the server's own and no finding
            spoken = series_next or (not wh['next_all'] and next_before)
            if nxt and spoken and nxt not in series_next and nxt not in wh['beside'] and nxt not in wh['opens'] and quest not in (next_before or ()):
                issues.append('next')
                notes.append(f'NextQuestID {nxt}, Wowhead ' + (f'has {sorted(series_next)} after it' if series_next else 'names no quest after it'))
            members = groups.get(group, set()) - {quest} if group > 0 else set()
            # Wowhead's Disables names the other faction's copies too: only quests the server has and this quest's
            # character may take count
            closes = {q for q in wh['disables'] if q in quests and same_player(players, quest, q)}
            if closes and closes != members:
                issues.append('exclusive')
                notes.append(f'ExclusiveGroup {group} ({sorted(members)}), Wowhead closes {sorted(closes)}')
            if wh['breadcrumb'] and crumb not in wh['breadcrumb']:
                issues.append('breadcrumb')
                notes.append(f'BreadcrumbForQuestId {crumb}, Wowhead: a breadcrumb for {sorted(wh["breadcrumb"])}')
                if len(wh['breadcrumb']) == 1 and has_row:
                    fix_crumb = next(iter(wh['breadcrumb']))
        # a quest behind one only an item starts: the item's luck gates both
        if prev and abs(prev) in item_started_only:
            issues.append('prev_item_started')
            notes.append(f'PrevQuestID {prev} is started by an item only ({", ".join(map(str, item_starts[abs(prev)]))})')
        items = item_starts.get(quest, [])
        chance = None
        if quest not in starters:
            if not items:
                if quest in (visible if visible is not None else pages):
                    issues.append('no_starter')
                    notes.append('no creature, object or item starts it; Wowhead names a starter')
            else:
                known = [item_sources.get(i) for i in items]
                best = max((c for c in known if c is not None), default=None)
                chance = best
                if best is None:
                    issues.append('start_item_no_source')
                    notes.append(f'start item {items} drops nowhere, no vendor sells it, no quest gives it')
                elif 0 < best < RARE_CHANCE:
                    issues.append('start_item_rare')
                    notes.append(f'start item {items} drops at {best:g}% at best')
        elif not starters[quest] and not items:
            issues.append('starter_not_spawned')
            notes.append('its starters stand nowhere in the world')
        for i in issues:
            counts[i] = counts.get(i, 0) + 1
        if not issues:
            continue
        join = lambda s: ','.join(map(str, sorted(s)))[:255] if s else ''
        out.append((quest, names.get(quest, ''), ','.join(issues)[:64], prev, nxt, group, crumb,
                    join(wh['requires'] | wh['any'] | wh['in_log']) if wh else None,
                    (wh['prev'] if wh['prev'] in series_prev else min(series_prev, default=None)) if wh else None,
                    (wh['next'] if wh['next'] in series_next else min(series_next, default=None)) if wh else None,
                    join(wh['disables']) if wh else None, join(wh['breadcrumb']) if wh else None,
                    ','.join(map(str, items))[:255], chance, fix_prev, fix_crumb, '; '.join(notes)))
    return out, counts


def _before(quest, chain):
    """The quests Wowhead says come before $quest: its requirements, the step before it in its series and the quests
    beside it there."""
    wh = wowhead_chain(quest, chain)
    return wh['requires'] | wh['any'] | wh['prev_all'] | wh['beside']

