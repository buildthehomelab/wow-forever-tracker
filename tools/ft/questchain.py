"""Where each quest stands among others, the server against Wowhead (tools/tracker.py quest_chain_checks).

Wowhead's quest page shows, beside its Quick Facts, the quest's series (the quests before and after it, in order),
the quests it requires ("Requires": every one of them; "Requires Any": one of them), the quests it closes ("Disables":
an exclusive group) and the quest it is a breadcrumb for. The crawler keeps them since record v8 as a page's chain:
{heading key: [quest...]}, the series with 0 for the page's own quest (tools/wowhead-pages/crawler.js questChain).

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
           'next': 0, 'series': []}
    for key, value in (chain or {}).items():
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
    return out


def compare(quests, addon, pages, starters, item_starts, item_sources, names=None, visible=None):
    """The findings: a row a quest, (quest, name, issues, prev, next, group, breadcrumb, wh_requires, wh_series_prev,
    wh_series_next, wh_disables, wh_breadcrumb, start_items, item_chance, fix_prev, fix_breadcrumb, note).

    quests: the server's quest ids (quest_template). addon: {quest: (PrevQuestID, NextQuestID, ExclusiveGroup,
    BreadcrumbForQuestId)}, the rows quest_template_addon has. pages: {quest: chain} of the Wowhead pages read with it
    (record v8 or later; {} when the page has none). starters: {quest: spawned} for the quests a creature or object
    starts, spawned True when one of them stands in the world. item_starts: {quest: [item...]}. item_sources: {item:
    best drop chance in percent, None when no loot, vendor or quest gives it}. visible: the quests whose Wowhead page
    names who starts them: a quest nobody starts is a finding only among them (the server and Wowhead keep many that
    scripts, spells or nothing give, placeholders and hidden tracking quests among them).
    """
    names = names or {}
    groups = {}
    for q, row in addon.items():
        if row[2]:
            groups.setdefault(row[2], set()).add(q)
    item_started_only = {q for q in item_starts if q not in starters}
    counts = {}
    out = []
    for quest in sorted(quests):
        prev, nxt, group, crumb = addon.get(quest, (0, 0, 0, 0))
        has_row = quest in addon
        page = pages.get(quest)
        wh = wowhead_chain(quest, page) if page is not None else None
        issues, notes = [], []
        fix_prev = fix_crumb = None
        if wh is not None:
            explicit = wh['requires'] | wh['any'] | wh['in_log']
            wanted = explicit or ({wh['prev']} if wh['prev'] else set())
            if prev and abs(prev) not in wanted:
                # a page that shows no chain at all says nothing of what comes before: only one that shows some does
                if wanted or page:
                    issues.append('prev' if wanted else 'prev_extra')
                    notes.append(f'PrevQuestID {prev}, Wowhead ' + (f'requires {sorted(wanted)}' if wanted else 'names no quest before it'))
            elif not prev and wanted:
                issues.append('prev_missing')
                notes.append(f'no PrevQuestID, Wowhead ' + (f'requires {sorted(explicit)}' if explicit else f'has {wh["prev"]} before it in its series'))
            plain = wh['requires'] | wh['in_log']
            if len(plain) == 1 and not wh['any'] and has_row:
                one = next(iter(plain))
                # below 0: to have in the log. A server that waits for it in the log where Wowhead only says
                # "Requires" is left as it is; one that waits for it done where Wowhead says "In Progress" is not
                want = -one if wh['in_log'] else one
                if (prev != want) if wh['in_log'] else (abs(prev) != one):
                    fix_prev = want
                    if prev and abs(prev) == one:
                        issues.append('prev')
                        notes.append(f'PrevQuestID {prev}, Wowhead requires {one} in progress (in the log)')
            if nxt and nxt != wh['next'] and nxt not in wh['opens'] and not (pages.get(nxt) is not None and quest in _before(nxt, pages[nxt])):
                issues.append('next')
                notes.append(f'NextQuestID {nxt}, Wowhead ' + (f'has {wh["next"]} after it' if wh['next'] else 'names no quest after it'))
            members = groups.get(group, set()) - {quest} if group > 0 else set()
            if wh['disables'] and wh['disables'] != members:
                issues.append('exclusive')
                notes.append(f'ExclusiveGroup {group} ({sorted(members)}), Wowhead closes {sorted(wh["disables"])}')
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
                    join(wh['requires'] | wh['any'] | wh['in_log']) if wh else None, wh['prev'] if wh else None, wh['next'] if wh else None,
                    join(wh['disables']) if wh else None, join(wh['breadcrumb']) if wh else None,
                    ','.join(map(str, items))[:255], chance, fix_prev, fix_crumb, '; '.join(notes)))
    return out, counts


def _before(quest, chain):
    """The quests Wowhead says come before $quest: its requirements and the step before it in its series."""
    wh = wowhead_chain(quest, chain)
    return wh['requires'] | wh['any'] | ({wh['prev']} if wh['prev'] else set())

