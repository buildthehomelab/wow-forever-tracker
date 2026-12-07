# Docker

ForeverTracker runs in one container: Apache and PHP 8.3 for the website, Python 3 and the `mysql` client for the
analysis. There is no launcher and no setup wizard: the container writes `config.ini` from its environment on every
start, and runs the first analysis by itself.

```bash
cp docker-compose.example.yml docker-compose.yml   # then fill in your values
docker compose up -d --build
docker compose logs -f tracker                     # the first analysis takes a few minutes
```

Open `http://127.0.0.1:8090/`.

To see on the page which build runs, give the image its commit when you build it:

```bash
FT_COMMIT=$(git rev-parse HEAD) docker compose up -d --build     # or: docker build --build-arg FT_COMMIT=$(git rev-parse HEAD) .
```

The footer then shows its first 8 characters after the version (to administrators only on a private tracker), linked
to the commit when `FT_REPOSITORY_URL` is set. `FT_COMMIT` is a build argument (`build.args` in the compose file), not
a setting of the running container. Without it nothing is shown.

## What it needs

| | |
|---|---|
| MySQL | A user that can read `world`, `hotfixes` and `auth` (`auth.realmlist`, and `battlenet_accounts`, `account`, `account_access` for game master logins) and write the tracker's own database. The Forge also needs write access to `world` and `hotfixes`: without it, it still previews the SQL, and applying fails. |
| Server data | Your server's data folder mounted at `/server/data`: `dbc/<locale>` (the DB2 files the worldserver loads), `maps`, `vmaps`, `mmaps`. |
| Official DB2 files | The client build's DB2 files, for the snapshot. When your server's DB2 files come from that same client build (extracted with `mapextractor`), they are the official ones and nothing else is needed. Otherwise extract them (`mapextractor -e 2`) into a folder, mount it, and point `FT_CLIENT_DBC` at it. |

The MySQL user, for a server whose databases are `world`, `hotfixes` and `auth`:

```sql
CREATE DATABASE IF NOT EXISTS forever_tracker DEFAULT CHARACTER SET utf8mb4;
CREATE USER 'tracker'@'%' IDENTIFIED BY 'change-me';
GRANT ALL PRIVILEGES ON forever_tracker.* TO 'tracker'@'%';
GRANT SELECT ON world.* TO 'tracker'@'%';
GRANT SELECT ON hotfixes.* TO 'tracker'@'%';
GRANT SELECT ON auth.realmlist TO 'tracker'@'%';
GRANT SELECT ON auth.battlenet_accounts TO 'tracker'@'%';
GRANT SELECT ON auth.account TO 'tracker'@'%';
GRANT SELECT ON auth.account_access TO 'tracker'@'%';
-- the Forge: GRANT SELECT, INSERT, UPDATE, DELETE ON world.* TO 'tracker'@'%'; (and on hotfixes.*)
```

A good use of the two kinds of access: point `FT_DB_WORLD` and `FT_DB_HOTFIXES` at a test copy of your databases with
write access, and keep the live ones read-only.

## At start

1. `config.ini` is written from the environment below (readable by the web server only). The setup wizard is not
   used; changes go in the environment.
2. In the background, once MySQL answers: the client build is `FT_BUILD`, or the highest `gamebuild` of
   `auth.realmlist`. When that build has no snapshot yet in the data volume, the container stores it
   (`tracker.py snapshot`), analyses (`tracker.py analyse`) and runs the locator (`tracker.py locate`). The progress
   is in `docker compose logs` and in the Forge, like *Run again*.
3. Apache starts at once; pages fill in when the analysis is done.

Logins are kept in the data volume (`data/sessions/`), so a restart or a new image logs nobody out. A session left
alone for 7 days ends.

A new client build on the server therefore gets its own snapshot, and the changelog compares it with the previous
one. Later runs: *Run again* in the Forge, or `docker compose exec -u www-data tracker python3 tools/tracker.py analyse`.

## Environment

| Variable | Default | |
|---|---|---|
| `FT_DB_HOST`, `FT_DB_PORT` | `mysql`, `3306` | MySQL |
| `FT_DB_USER`, `FT_DB_PASSWORD` | `tracker`, *required* | MySQL user |
| `FT_DB_TRACKER` | `forever_tracker` | Database of the tracker's `ft_*` tables |
| `FT_DB_WORLD`, `FT_DB_HOTFIXES`, `FT_DB_AUTH` | `world`, `hotfixes`, `auth` | Your server's databases |
| `FT_BUILD_DB`, `FT_BUILD_USER`, `FT_BUILD_PASSWORD` | `ft_world_build`, none, none | The [world build](WORLD-BUILD.md)'s scratch database and its own MySQL account: every right on that database, no right to write anywhere else |
| `FT_DB_QUERY_USER`, `FT_DB_QUERY_PASSWORD` | none, made from `FT_DB_PASSWORD` | The Forge's Query page's own MySQL account: SELECT only, checked before every query; without it the page runs nothing ([FORGE.md](FORGE.md), "Read-only SQL") |
| `FT_SERVER_DATA` | `/server/data` | Server data folder inside the container |
| `FT_DBC_LOCALE` | `enUS` | Locale folder of the DB2 files (`enUS` or `frFR`) |
| `FT_CLIENT_DBC` | `$FT_SERVER_DATA/dbc` | Official DB2 files for the snapshot (a folder with `<locale>` sub-folders, or flat) |
| `FT_BUILD` | from `auth.realmlist` | Client build of the server data |
| `FT_ANALYSE_ON_START` | `new-build` | `new-build`: only for a build without a snapshot; `always`; `never` |
| `FT_WOWHEAD` | `1` | `0`: the analysis does not ask Wowhead's public tooltips for the names of new quests the server lacks, nor check the items players cannot get and the new trainer spells (the first check of ~7,000 items takes about an hour, then it is cached) |
| `FT_PHASE` | empty | Last release phase your realm has opened ([PHASES.md](PHASES.md)): empty = by the phases' dates; a phase key, a number, `all` or `none` |
| `FT_PHASES_FILE` | `tools/phases/forever.json` | Another phase list, or `none`. A change re-analyses once |
| `FT_LOCATE` | `1` | `0`: no locator after the first analysis (it asks Wowhead's public tooltips, slowly) |
| `FT_ADMIN_USER`, `FT_ADMIN_PASSWORD` | `admin`, empty | Local administrator; empty password: game masters only |
| `FT_GM_LEVEL` | `3` | GM level a game account needs to log in as an administrator |
| `FT_VENDOR_ENTRY` | `0` | Default vendor the Forge proposes |
| `FT_PUBLIC` | `1` | `0`: only administrators see the tracker |
| `FT_TIMEZONE` | `TZ`, else `UTC` | The site's clock, as a [timezone name](https://www.php.net/manual/en/timezones.php) (`Europe/Paris`, `America/Toronto`): the dates it shows, and the midnight at which a [release phase](PHASES.md) opens. An `FT_TIMEZONE` PHP does not know stops the start; such a `TZ` runs as UTC, with a line in the log |
| `FT_LANGUAGE` | `en` | `en` or `fr`: the default interface language |
| `FT_LANGUAGES` | `en,fr` | `en`: English only, everywhere (no French names or language switch); `fr`: French only. A change analyses again at the next start |
| `FT_SITE_NAME`, `FT_HOME_URL`, `FT_HOME_LABEL`, `FT_REPOSITORY_URL` | | `[site]` of [CONFIGURATION.md](CONFIGURATION.md) |
| `FT_RA_HOST`, `FT_RA_PORT`, `FT_RA_USER`, `FT_RA_PASSWORD` | empty, `3443` | Remote console for spawns ([SPAWNS.md](SPAWNS.md)) |
| `FT_WOWHEAD_RECHECK_DAYS` | `7` | Days after which a "Wowhead does not know it" answer is asked again (Forever keeps content for players to discover; Wowhead learns it later). *Run again* in the Forge asks Wowhead too while `FT_WOWHEAD` is 1 |
| `FT_WOWHEAD_REFRESH_DAYS` | `30` | An answer Wowhead gave is asked again after about this many days (spread by id so they do not all come due together); `0`: kept for good |
| `FT_WOWHEAD_BRANCH`, `FT_WOWHEAD_PAUSE` | `forever`, `0.4` | Locator |
| `FT_FORGE_TRAINER_GUESS` | `1` | `0`: no trainer fixes guessed from the client's skill lines; trainer spells come from imports (NorgannonDB) only. A change re-analyses once |
| `FT_ICYVEINS_MAX` | `100000` | Most Icy Veins lookups in one import run (two a second; a full mirror is about 67,000); the next run goes on from the mirror |
| `FT_ICYVEINS_RESUME` | `1` | `0`: an Icy Veins import that a restart cut short is not started again by the container; press *Import Icy Veins* to go on with it |
| `FT_QUESTIE_COMMIT` | (empty) | A QuestieDB commit to read instead of the newest commit of its master branch |
| `FT_QUESTIE_QUEST_CHANCE` | `40` | Drop chance of a quest item QuestieDB names where the server gives that item nowhere yet |
| `FT_WIKI_EVERY_HOURS` | `24` | Hours between readings of warcraft.wiki.gg's WoW Forever pages through its API (about seventy requests, one a second); each reading becomes an import card. `0`: never |
| `FT_QUESTIE_EVERY_HOURS` | `6` | Hours between checks of QuestieDB's master branch on GitHub; a new commit becomes an import card for its drops. `0`: never |
| `FT_ATLASLOOT_EVERY_HOURS` | `6` | Hours between AtlasLoot checks on CurseForge; a new version becomes an import card (never applied by itself). `0`: never |
| `FT_FOREVERCHANGES_EVERY_HOURS` | `6` | Hours between visits of foreverchanges.pro (up to `[foreverchanges] limit` files each, the gaps first, then the rest of the site); each makes an import card (never applied by itself). `0`: never |
| `FT_CLIENT_EVERY_HOURS` | `6` | Hours between checks of Blizzard's version server for a new client build, read from the CDN when there is one (docs/CLIENT.md); `0`: never. The first check follows the start's own analysis; **Check the client now** in the Forge does one at once |
| `FT_CLIENT_HOTFIX_CACHE` | *(empty)* | The address of a hotfix cache (`DBCache.bin`) of the live game; empty: the public mirror of live WoW: Forever. It is downloaded with every client check and stored with the snapshot of its build (docs/CLIENT.md) |
| `FT_CLIENT_PRODUCT` | `wowf` | The game whose live build is read (`wowf`: WoW: Forever) |
| `FT_CLIENT_HISTORY` | `wow_classic_beta:1.60.` | The other products whose builds count as earlier builds of the game, each with the versions that count; the client check stores every earlier build once, so the changelog goes back to the first beta (docs/CLIENT.md). `off`: no earlier builds |
| `FT_CLIENT_VANILLA` | `wow_classic:1.13.2.31650` | The client that stands for the original game (patch 1.12), stored once as the build before the first beta: the changelog starts there and the first beta build is compared with it (docs/VANILLA.md). `off`: the changelog starts at the first beta build |
| `FT_CLIENT_BUILD_LIST` | *(empty)* | The address of the list of earlier builds; empty: wago.tools' |
| `FT_CLIENT_MAP_IMAGES` | *(empty)* | The zone map pictures the Spawns page draws positions on: an address with `{id}` (UiMap id) and `{product}`; empty: wago.tools' maps; `off`: none. Downloaded once per build into `data/maps` |
| `FT_SOURCES_TRUST` | *(empty)* | The sources, most trusted first (`wowhead,questie,icyveins`); the ones left out follow in the default order: `wowhead, norgannondb, icyveins, eglink, foreverdb, atlasloot`. The game client and the CDN always come before all of them (docs/SOURCES.md, *Rows the server already has*) |
| `FT_IMPORTS_AUTO_APPLY` | `1` | `1`: each import card is applied as soon as it is made (spawns only while the worldserver is stopped). `0`: cards wait for their Apply button |
| `FT_IMPORTS_SPAWN_MOVE_YARDS` | `40` | A spawn a card places this close to an unconfirmed one of the same kind moves that one there instead of adding a second. `0`: never move |
| `FT_SOURCES_CHANGE_CORE` | `1` | `1`: the core's own rows rank below every source, so a newer import's values replace them. `0`: imports change only rows an import wrote |
| `FT_SOURCES_REFRESH` | `1` | `0`: imports only add what is missing; they no longer propose a new value for a drop chance that moved |
| `FT_SOURCES_CHANCE_TOLERANCE` | `10` | A drop chance has moved when it changed by this percent of what it was (and by 0.05 points at least) |
| `FT_ATLASLOOT_GUESS` | `1` | `0`: AtlasLoot drops without a measured chance are left out instead of getting an even share of their boss's list |
| `FT_NORGANNONDB_COMMIT` | empty | NorgannonDB commit the import reads (empty: the tested one) |
| `FT_FORGE_TRAINER_SKIP_IDS` | empty | Spell ids and ranges the Forge never offers at trainers (`400000-499999, 12345`); a change re-analyses once at the next start |

Values may not contain a double quote.

## Not in the container

- The Windows launcher (`ForeverTracker.exe`, the `.bat` files) and the setup wizard.
- ForeverScribe notes: they are read from the SavedVariables of a game client on the same computer, and the
  container has none. World data files in WowPacketParser's SQL format import as usual (Forge, *Imports*).
- Installing the ForeverForge addon from the Forge (no game client in the container): copy `addon/ForeverForge` into
  your client's `Interface/AddOns` yourself.
