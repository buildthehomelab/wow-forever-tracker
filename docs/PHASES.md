# Release phases

The official client carries content the game has not opened yet: the later raids sit in the client months before
their release. Without phases the tracker lists their bosses, loot and quests as missing, and the work list mixes
what players can't get today with what nobody can get yet.

A **release phase** groups that content. Until the phase opens, what it brings shows as **Later** instead of missing.
It stays out of the coverage figures and the work list, but you can still browse it.

## The phase list

`tools/phases/forever.json` lists WoW Forever's phases in release order:

```json
{
 "phases": [
  {"key": "first-raids", "name": "First raids", "opens": "2026-12-09", "maps": ["Onyxia's Lair", "Hyjal Summit", "The Barrow Deeps"]},
  {"key": "later-raids", "name": "Later raids", "opens": null, "maps": ["Molten Core", "Blackwing Lair", "..."]}
 ]
}
```

| Field | Meaning |
|---|---|
| `key` | Short name, used by `[phases] current` |
| `name` | Shown on the badges and the overview |
| `opens` | The day the phase opens (`YYYY-MM-DD`), or `null` while no date is announced |
| `source` | Where the date or the list comes from (shown on hover) |
| `maps` | Instances, by English name or map id |
| `npcs` | Creatures, by id or English name (world bosses, event creatures outside an instance) |
| `objects`, `quests`, `items`, `spells` | Ids, for what the rules below miss (a spell nothing teaches on the live game yet) |
| `wowhead_no_source` | `true` on one phase (the shipped file: *Not out yet*): see below |

You only list the instances. The analysis works out the rest from the server's data:

- the instance's **bosses**, and the **creatures and objects** spawned only inside tagged instances. A creature not
  spawned yet counts if it has a boss's name, or if the locator placed it there.
- an **item** whose sources all belong to a phase: creature loot (reference tables included), vendors, chests,
  quest rewards, containers and crafts.
- a **quest** whose givers (its starting item included) or enders all belong to a phase, or one of whose objectives
  does. A quest sorted under a tagged instance belongs to its phase too, unless both a giver and an ender stand in the
  open world: an attunement sorted under its raid stays open.
- a **spell, recipe, mount or pet** that only tagged items or quests teach, and a **toy** through its item.

One source in the open world keeps a thing released: a trainer, fishing, a vendor outside, or a creature that also
stands outside. When a thing has sources in several phases, it opens with the earliest one. Anything the rules can't
place stays a normal gap. The tracker would rather show one gap too many than hide a real one.

**Items Wowhead names no source for.** An item the server gives in no way, whose Forever page on Wowhead was read and
names no source either (no drop, vendor, quest, craft, container, skinning or fishing tab), goes to the phase marked
`wowhead_no_source`, with what only it gives (a recipe it teaches). Live WoW Forever does not hand those out yet: they
are not gaps of the server. The pages are those of the cache the Imports page keeps (`tools/wowhead-pages/cache` and
`data/wowhead-pages`, the newest answer of each). The website keeps these items in the crawl queue, so their pages are
read again when they get old (about a month); once one names a source, the next analysis puts the item back among the
gaps and the Wowhead import writes its rows. A page not read yet, or one Wowhead does not have, changes nothing.

The analysis log lists what each phase tagged. It also names any instance in the list that the client doesn't carry:
an encrypted map, a renamed one, or a typo.

An encrypted instance has no name to match, so list it by map id. The shipped file does that for map 3002: the client
has no Map row for it but two raid encounters on it, so it is one of the two new first raids.

Editing the list needs a new analysis (the Forge's *Run again*). With Docker, set `FT_PHASES_FILE` to use another
file. The container analyses again once at its next start whenever the list's contents change: another file, or a
new image that ships new dates.

## Which phases are open

The website decides this each time a page loads, so a phase opening needs no new analysis:

- by default, each phase opens on its own `opens` date. A phase with no date stays closed, without holding back
  the others. The day starts at midnight on the website's clock: PHP's `date.timezone`, which the container sets from
  `FT_TIMEZONE` (else `TZ`, else UTC, where a phase would open hours early or late for your players).
- `[phases] current` in `config.ini` (`FT_PHASE` with Docker) overrides the dates for a realm that runs ahead of or
  behind the official game. It takes a phase key (`first-raids`: that phase and every one listed before it), a number
  (`1` = the first phase, `2` = the first two), `all` (every phase open, as before) or `none` (only launch content).

## Where it shows

- **Overview**: coverage counts only open content. A notice lists the gaps each later phase will bring.
- **To add**: lists open content by default. *Later phases* lists what the closed phases will bring, and
  *Everything* lists both. The CSV gets a `phase` column.
- **Catalogue**: a *Later* tile and status filter. The other filters count open content only.
- **Resource pages, tooltips, search**: a blue badge naming the phase, and a tag with its date.
- **The Forge, Items tab**: leaves later items out by default, because selling them at a vendor would release them
  early. The *Later phases* switch shows them.
- **The Forge, Imports** ([open data sources](SOURCES.md), Wowhead quest enders): a card brings nothing for an item,
  quest or trainer spell whose phase is closed, and says how many it left out for that reason. Make the card again
  once the phase is open.

- **The Forge, Later**: what each closed phase needs, gathered before it opens: its quests with who gives and takes
  them, the creatures and objects the server lacks, its items with where they come from, and which source holds each
  ([GATHER.md](GATHER.md)). The Wowhead crawl and Import Icy Veins read what it names.

A resource the server already provides keeps its *Available* status, even if its phase is closed.

## Instances Forever does not use

Some instances in the client will never open in WoW: Forever, so they get no phase. These are Season of Discovery's,
which the Classic Era client gained after the original game (The Tainted Scar, Karazhan Crypts, Scarlet Enclave...), and
the original game's unused Emerald Dream and Caverns of Time maps. The analysis lists them and their bosses under
*Internal / test*, like the items Wowhead marks as Season of Discovery ones. The rule is in `tools/ft/baseline.py`
(`season_map`): an instance above the original game's ids that is in the Classic Era client.

The same goes for boss rows that are no boss of their own (`tools/ft/bosses.py`): Season of Discovery's raid versions of
Blackfathom Deeps, Gnomeregan and the Sunken Temple, and a fight the client lists again in the same instance (the
lowest id is the one counted). A boss is found first by the core's own word: its instance scripts say which creature
is which encounter (`tools/world/summoned.json`, see docs/ARCHITECTURE.md), so no name is compared. It counts as present
when it is spawned in the instance, or when a script brings it in instead: the instance script names it, or a summon
group, a SmartAI summon, a summoning spell or a C++ `SummonCreature` call names its creature. Its page then says "Not
spawned: a script brings in creature N". A creature that only has a C++ script in an instance that has one still
counts, with a "Placed by a script: check in game" note that weighs nothing. Where no script names the creature, names
decide: the same name first, then the boss's name as whole words of the creature's (Sneed in Sneed's Shredder, not
Hakkar in Hakkari Priest). Encounters named after an event (The Seven, Ring of Law) are found by one of their
creatures.

An item with no source at all does not say when it opens. When every item of the same name that has a source waits
for a phase, it waits with them (Forever's own copy of Sulfuras, a new id without a loot row yet).

Also under *Internal / test*: a boss of a test instance, placeholder mounts, pets, toys and recipes (`[PH] ...`), and
flight points nobody flies from: boats, zeppelins and script targets of the original game (no faction can use them),
and a battleground's own nodes. Unnamed recipes stay visible: no name is no reason to hide them.

Spells of a class or profession skill line go there too when nobody learns them: the game data marks them as never
learned (`SkillLineAbility.AcquireMethod` 3) or another spell casts them, and no trainer or item holds them. So does a
spell or recipe that only items teach, when each of those items is a test item or a Season of Discovery leftover.
An item missing from the client counts the same way for a Season of Discovery spell only. An original recipe whose
unused pattern is gone (the Naxxramas frost resistance sets, quest recipes) and a spell new in Forever whose item is
not in the client yet (content still locked) stay on the list. The rules are in `tools/ft/rules.py` (`granted_spells`) and `tools/ft/output.py` (`leftover`).

Two more kinds go there:

- **Season of Discovery spells:** spells the Classic Era client gained after the original game (above the "new"
  cut-off and in that client: runes, Season recipes, the anniversary Qiraji mounts, Season of Discovery's own
  Naxxramas sets) that nothing on the realm teaches, or only Season items do. A Season recipe Forever re-issued with
  an item of its own stays on the list.
- **Original spells nobody ever learned:** an original spell nothing on the realm teaches (no trainer list, quest,
  item or conversation) that the original game taught nowhere either: no trainer, quest or conversation of the
  Classic database or VMaNGOS pack (`data/classicdb/pack.cdbpack`, `data/vmangos/pack.cdbpack`, Imports) teaches it or a spell leading to
  it. These are procs, form and stance passives, old talent ranks and what an item casts. Without a pack they stay
  on the list.
- **What the original game never gave out:** an original item players cannot get that the original game gave out
  nowhere (no loot table, vendor, quest or spell of the Classic database pack, format 3), and an original spell only
  such items teach: removed mounts, promotional pets, plans and patterns never released.

Spells of a skill line Blizzard marks as not for players (`[DNT]`, "Test Profession [DNT]") are not read as spells
of a player's skill line at all.
