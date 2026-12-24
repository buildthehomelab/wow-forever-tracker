#!/bin/sh
# ForeverTracker container start (docs/DOCKER.md):
#   1. writes config.ini from the FT_* environment (every start, so the environment is the only place to change it)
#   2. in the background, when the server's client build has no snapshot yet: snapshot, analyse, then the locator
#   3. runs the command (Apache)
set -eu

ROOT=/opt/forever-tracker
CONFIG="$ROOT/config.ini"
DATA="$ROOT/data"
SERVER_DATA="${FT_SERVER_DATA:-/server/data}"
LOCALE="${FT_DBC_LOCALE:-enUS}"

say() { echo "[forever-tracker] $*"; }

# config.ini quotes every value: a " or a line break inside one would break the file
for var in FT_LANGUAGES FT_DB_HOST FT_DB_USER FT_DB_PASSWORD FT_DB_TRACKER FT_DB_WORLD FT_DB_HOTFIXES FT_DB_AUTH FT_BUILD_DB FT_BUILD_USER FT_BUILD_PASSWORD FT_DB_QUERY_USER FT_DB_QUERY_PASSWORD FT_SITE_NAME \
           FT_ADMIN_USER FT_ADMIN_PASSWORD FT_SOURCES_TRUST FT_CLIENT_PRODUCT FT_CLIENT_HOTFIX_CACHE FT_CLIENT_HISTORY FT_CLIENT_BUILD_LIST FT_CLIENT_VANILLA FT_CLIENT_MAP_IMAGES FT_RA_HOST FT_RA_USER FT_RA_PASSWORD FT_HOME_URL FT_HOME_LABEL FT_SERVER_DATA FT_CLIENT_DBC FT_PHASE FT_PHASES_FILE; do
    eval "value=\${$var:-}"
    case "$value" in
        *\"*|*'
'*) say "ERROR: $var must not contain a double quote or a line break"; exit 1 ;;
    esac
done
# The Query page's read-only MySQL account: without a password of its own, one made from FT_DB_PASSWORD the same way
# Everlake's tracker-setup.sh makes it (sha256 of "query:" and that password), so no second secret is needed
if [ -n "${FT_DB_QUERY_USER:-}" ] && [ -z "${FT_DB_QUERY_PASSWORD:-}" ]; then
    FT_DB_QUERY_PASSWORD="$(printf 'query:%s' "${FT_DB_PASSWORD:-}" | sha256sum | cut -c1-64)"
fi
case "${FT_ADMIN_USER:-admin}" in
    *[!A-Za-z0-9_.-]*) say "ERROR: FT_ADMIN_USER may hold only letters, digits, _ . -"; exit 1 ;;
esac
: "${FT_DB_PASSWORD:?set FT_DB_PASSWORD}"

admins=""
if [ -n "${FT_ADMIN_PASSWORD:-}" ]; then
    hash="$(php -r 'echo password_hash(getenv("FT_ADMIN_PASSWORD"), PASSWORD_DEFAULT);')"
    admins="${FT_ADMIN_USER:-admin} = \"$hash\""
else
    say "no FT_ADMIN_PASSWORD: only game masters (Battle.net login, GM level ${FT_GM_LEVEL:-3}+) can open the Forge"
fi

umask 027
cat > "$CONFIG" <<EOF
; Written by docker/entrypoint.sh from the container's environment on every start: change the environment, not this file.
[site]
name = "${FT_SITE_NAME:-Forever Tracker}"
default_language = "${FT_LANGUAGE:-en}"
languages = "${FT_LANGUAGES:-en,fr}"
public = ${FT_PUBLIC:-1}
home_url = "${FT_HOME_URL:-}"
home_label = "${FT_HOME_LABEL:-}"
repository_url = "${FT_REPOSITORY_URL:-}"

[tools]
python = "python3"

[database]
host = "${FT_DB_HOST:-mysql}"
port = ${FT_DB_PORT:-3306}
user = "${FT_DB_USER:-tracker}"
password = "${FT_DB_PASSWORD}"
tracker = "${FT_DB_TRACKER:-forever_tracker}"
world = "${FT_DB_WORLD:-world}"
hotfixes = "${FT_DB_HOTFIXES:-hotfixes}"
auth = "${FT_DB_AUTH:-auth}"
query_user = "${FT_DB_QUERY_USER:-}"
query_password = "${FT_DB_QUERY_PASSWORD:-}"

[build]
database = "${FT_BUILD_DB:-ft_world_build}"
user = "${FT_BUILD_USER:-}"
password = "${FT_BUILD_PASSWORD:-}"

[server]
root = "$SERVER_DATA"
dbc = "dbc/$LOCALE"
maps = "maps"
vmaps = "vmaps"
mmaps = "mmaps"
build = ${FT_BUILD:-0}
build_file = ""
mysql = "/usr/bin/mysql"

[console]
host = "${FT_RA_HOST:-}"
port = ${FT_RA_PORT:-3443}
user = "${FT_RA_USER:-}"
password = "${FT_RA_PASSWORD:-}"

[client]
path = ""
product = "${FT_CLIENT_PRODUCT:-wowf}"
hotfix_cache = "${FT_CLIENT_HOTFIX_CACHE:-}"
history = "${FT_CLIENT_HISTORY:-wow_classic_beta:1.60.}"
build_list = "${FT_CLIENT_BUILD_LIST:-}"
vanilla = "${FT_CLIENT_VANILLA:-wow_classic:1.13.2.31650}"
map_images = "${FT_CLIENT_MAP_IMAGES:-}"

[forge]
trainer_skip_ids = "${FT_FORGE_TRAINER_SKIP_IDS:-}"
trainer_guess = ${FT_FORGE_TRAINER_GUESS:-1}

[icyveins]
max = ${FT_ICYVEINS_MAX:-100000}

[atlasloot]
guess = ${FT_ATLASLOOT_GUESS:-1}

[sources]
trust = "${FT_SOURCES_TRUST:-}"
refresh = ${FT_SOURCES_REFRESH:-1}
chance_tolerance = ${FT_SOURCES_CHANCE_TOLERANCE:-10}
change_core = ${FT_SOURCES_CHANGE_CORE:-1}

[imports]
auto_apply = ${FT_IMPORTS_AUTO_APPLY:-1}
spawn_move_yards = ${FT_IMPORTS_SPAWN_MOVE_YARDS:-40}

[questie]
commit = "${FT_QUESTIE_COMMIT:-}"
quest_chance = ${FT_QUESTIE_QUEST_CHANCE:-40}

[norgannondb]
commit = "${FT_NORGANNONDB_COMMIT:-}"

[wowhead]
branch = "${FT_WOWHEAD_BRANCH:-forever}"
pause = ${FT_WOWHEAD_PAUSE:-0.4}
analyse = ${FT_WOWHEAD:-1}
recheck_days = ${FT_WOWHEAD_RECHECK_DAYS:-7}
refresh_days = ${FT_WOWHEAD_REFRESH_DAYS:-30}
recheck_pages = ${FT_WOWHEAD_RECHECK_PAGES:-300}
card_minutes = ${FT_WOWHEAD_CARD_MINUTES:-30}
writ_days = ${FT_WOWHEAD_WRIT_DAYS:-3}
push_token = "${FT_WOWHEAD_PUSH_TOKEN:-}"

[collector]
auto_apply = 0

[phases]
file = "${FT_PHASES_FILE:-}"
current = "${FT_PHASE:-}"

[admin]
gm_level = ${FT_GM_LEVEL:-3}
vendor_entry = ${FT_VENDOR_ENTRY:-0}

[admins]
$admins
EOF
chown root:www-data "$CONFIG"
chmod 640 "$CONFIG"
umask 022
chown www-data:www-data "$DATA"
# sessions live in the data volume (docker/php.ini), so a restart logs nobody out; the web server alone reads them
mkdir -p "$DATA/sessions"
chown www-data:www-data "$DATA/sessions"
chmod 700 "$DATA/sessions"
say "config.ini written (database ${FT_DB_USER:-tracker}@${FT_DB_HOST:-mysql}, world ${FT_DB_WORLD:-world}, hotfixes ${FT_DB_HOTFIXES:-hotfixes})"

# PHP's clock. Release phases open at midnight in this zone (docs/PHASES.md) and the site shows its dates in it:
# FT_TIMEZONE, else the container's TZ, else UTC. A name PHP does not know would run as UTC without a word, so it is
# checked here, and written where both Apache's PHP and the command-line one read it.
timezone="${FT_TIMEZONE:-${TZ:-UTC}}"
timezone_ok=1
case "$timezone" in
    *[!A-Za-z0-9_+/-]*) timezone_ok=0 ;;
    *) php -r 'exit(in_array($argv[1], DateTimeZone::listIdentifiers(DateTimeZone::ALL_WITH_BC), true) ? 0 : 1);' "$timezone" || timezone_ok=0 ;;
esac
if [ "$timezone_ok" = "0" ]; then
    if [ -n "${FT_TIMEZONE:-}" ]; then say "ERROR: FT_TIMEZONE=\"$timezone\" is no timezone PHP knows (for example Europe/Paris, America/Toronto, UTC)"; exit 1; fi
    say "TZ=\"$timezone\" is no timezone PHP knows: using UTC (set FT_TIMEZONE, for example Europe/Paris)"
    timezone=UTC
fi
printf '; Written by docker/entrypoint.sh at every start: FT_TIMEZONE, else TZ, else UTC.\ndate.timezone = "%s"\n' "$timezone" \
    > "${PHP_INI_DIR:-/usr/local/etc/php}/conf.d/forever-tracker-timezone.ini"
# the analysis (Python) and the logs keep the same clock as the website: the date an analysis writes is read back by PHP
export TZ="$timezone"
say "timezone $timezone"

# (An import's lock, data/source-<source>.running, is held by its process and let go by the system when the process
# ends: a file left by a run this restart killed locks nothing, and needs no cleaning here.)

as_www() { setpriv --reuid=www-data --regid=www-data --init-groups -- "$@"; }

# Waits until MySQL answers, 5 minutes at most: 0 once it does, else 1 after saying so ("$1": what is given up). The
# mysql client's settings stay in "$cnf" for the caller, who removes the file.
mysql_wait() {
    cnf="$(mktemp)"
    printf '[client]\nhost=%s\nport=%s\nuser=%s\npassword="%s"\n' "${FT_DB_HOST:-mysql}" "${FT_DB_PORT:-3306}" \
        "${FT_DB_USER:-tracker}" "$FT_DB_PASSWORD" > "$cnf"
    tries=0
    until mysql --defaults-extra-file="$cnf" -N -e 'SELECT 1' >/dev/null 2>&1; do
        tries=$((tries + 1))
        if [ "$tries" -ge 60 ]; then
            say "MySQL at ${FT_DB_HOST:-mysql} still unreachable after 5 minutes: $1"
            mysql --defaults-extra-file="$cnf" -N -e 'SELECT 1' 2>&1 | sed 's/^/[forever-tracker] /' || true
            return 1
        fi
        sleep 5
    done
}

# The first analysis (and a new snapshot each time the server moves to another client build), in the background so
# the website is up at once. It writes the log the Forge's "Run again" reads, so the site shows it running.
first_run() {
    mysql_wait "no analysis this start" || { rm -f "$cnf"; return; }
    build="${FT_BUILD:-0}"
    if [ "$build" = "0" ]; then
        build="$(mysql --defaults-extra-file="$cnf" -N -e "SELECT COALESCE(MAX(gamebuild), 0) FROM \`${FT_DB_AUTH:-auth}\`.realmlist" 2>/dev/null || echo 0)"
    fi
    rm -f "$cnf"
    if [ -z "$build" ] || [ "$build" = "0" ]; then
        say "client build unknown (set FT_BUILD, or the user needs SELECT on ${FT_DB_AUTH:-auth}.realmlist): no analysis"; return
    fi
    languages="${FT_LANGUAGES:-en,fr}"
    # Bumped when a new image analyses differently (2: "new in Forever" against the Classic Era client; 3: trainer fixes
    # skip talents and FT_FORGE_TRAINER_SKIP_IDS, which is part of the marker too; 4: Wowhead checks new items and
    # trainer spells; 5: every item players cannot get, Season of Discovery ones included; 6: items
    # Wowhead does not know stay visible, creature checks; 7: release phases, the phase list's checksum is part of the marker; 8: Season of Discovery
    # instances and their bosses go to Internal / test; 9: bosses counted once and found when a script summons them,
    # battlegrounds, flight points nobody flies from, placeholder mounts; 10: what the core's scripts summon counts as
    # present, quest text is checked, real names no longer read as test names; 11: flight points nobody learns, a
    # zone's creatures counted inside its map's rectangle; 12: whose side a creature is on, against the live game; 18: the core's own Classic
    # scripts that teach, Omarion's and the Field Repair Bot schematic's; 19: SmartAI timed action lists a conversation
    # choice calls; 20: the SmartAI rows a choice links to, and only what a conversation's spell teaches counts;
    # 21: Knot Thimblejack, the engineering transporters and Omarion teach, core fork PR 60; 22: Season of Discovery
    # spells and original spells the original game never taught are internal; 23: items the original game never gave
    # out, and the spells only they teach; 24: the core's scripts read again, f6bb68c6: helpers, arrays, entry swaps;
    # 31: the healthstones the core's warlock script makes, crafts only internal items teach, the client's system
    # items; 32: the Craftsman's Writs, ft_meta writ_items; 33: the work list of what later phases need,
    # data/gather.json; 34: Extras; 35: old twins weighed by distance; 36: Crowded asks QuestieDB's traces and EG Link's sightings too;
    # 37: a player's spell nothing handles (no SpellScript, the core's C++ silent) or that never procs is incomplete);
    # 38: the spawn audit (ft_spawn_audit), which downloads the reference worlds once: the stored
    # analysis is then redone once at the next start; 39: a proc aura whose script runs it on a timer (Poised) procs;
    # 40: the spawn audit counts a spawn whose creature a script picks as each of them (spawn_picks.json);
    # 41: it counts a spawn an event only removes, leaves out VMaNGOS' disabled spawns (the packs are made again).
    # 42: the core's spells read again from core b1a2ea9935 (Karrz 0.1.39).
    # 43: quest rewards given or offered as a choice, against the live game (ft_quest_checks).
    # 44: spell tables the core names (ClassicSealJudgements), dummies checked by hand (reviewed_dummies.json).
    # 45: spells WoW: Forever made are not excused by the Classic database, seal judgements, quest rewards Forever changed.
    # 46: a chest's personal and push loot (data30, data33) are sources too.
    # 47: a dummy aura conditions read, or whose trigger spell the core casts on proc, is handled.
    # 48: a zone counts only the quests Forever gives, and passes those whose own check passes.
    # 49: the class stat check (ft_class_checks: races and classes a Classic formula gives nothing).
    # 50: quest false positives: hotfix quest-start items, object and core-script casts, death-item auras, not-on-live quests.
    # 51: the core's scripts and spells read again from core b36369c2a0 (ForeverCore 0.1.44): the new raids' fights.
    # the phase list's contents count, not only its name: a new image may ship new dates or raids
    phases_file="${FT_PHASES_FILE:-tools/phases/forever.json}"
    case "$phases_file" in none) ;; /*) ;; *) phases_file="$ROOT/$phases_file" ;; esac
    phases_sum="$( [ -f "$phases_file" ] && sha1sum "$phases_file" | cut -c1-12 || echo "$phases_file")"
    marker="$languages analysis=51 phases=$phases_sum skip=${FT_FORGE_TRAINER_SKIP_IDS:-} guess=${FT_FORGE_TRAINER_GUESS:-1}"
    if [ -d "$DATA/builds/$build" ]; then
        if [ "$(cat "$DATA/languages" 2>/dev/null || true)" != "$marker" ]; then
            say "languages or analysis changed ($marker): analysing again"
        elif [ "${FT_ANALYSE_ON_START:-new-build}" != "always" ]; then
            say "build $build already stored: no analysis at start (the Forge's Run again, or FT_ANALYSE_ON_START=always)"; return
        fi
        steps="analyse"
    else
        client_dbc="${FT_CLIENT_DBC:-$SERVER_DATA/dbc}"
        if [ ! -f "$client_dbc/$LOCALE/SpellName.db2" ] && [ ! -f "$client_dbc/SpellName.db2" ]; then
            say "no official DB2 files in $client_dbc (SpellName.db2): mount them or set FT_CLIENT_DBC"; return
        fi
        steps="snapshot analyse"
    fi
    [ "${FT_LOCATE:-1}" = "1" ] && steps="$steps locate"
    log="$DATA/analysis.log"
    for step in $steps; do
        date +%s > "$DATA/analysis.state"; chown www-data:www-data "$DATA/analysis.state"
        : > "$log"; chown www-data:www-data "$log"
        say "build $build: $step (log in data/analysis.log)"
        case "$step" in
            snapshot) set -- snapshot --dbc "$client_dbc" --build "$build" --locale "$LOCALE" --source container ;;
            analyse) if [ "${FT_WOWHEAD:-1}" = "1" ]; then set -- analyse --wowhead; else set -- analyse; fi ;;
            *) set -- "$step" ;;
        esac
        if as_www python3 -X utf8 -u "$ROOT/tools/tracker.py" "$@" >> "$log" 2>&1; then ok=1; else ok=0; fi
        echo FT-END >> "$log"
        tail -n 3 "$log" | sed 's/^/[forever-tracker]   /'
        if [ "$ok" = "0" ]; then say "$step failed: stopping here (full log: data/analysis.log)"; return; fi
        [ "$step" = "analyse" ] && echo "$marker" > "$DATA/languages"
    done
    say "build $build: done"
}

# An Icy Veins import runs for hours (one lookup per gap, two a second) and a restart kills it. The run leaves
# data/source-icyveins.resume while it is in flight (tools/source-import.php; removed when the run ends by itself, or
# stops because Icy Veins does not answer). Still there at start, the run goes on from its cache, once MySQL answers
# and no analysis runs: an analysis rewrites the gaps the import aims at. FT_ICYVEINS_RESUME=0: only by the button.
icyveins_resume() {
    [ -f "$DATA/source-icyveins.resume" ] || return 0
    if [ "${FT_ICYVEINS_RESUME:-1}" = "0" ]; then
        say "Icy Veins: an import was cut short; FT_ICYVEINS_RESUME=0, so only The Forge > Imports > Import Icy Veins goes on with it"
        return 0
    fi
    if ! mysql_wait "the Icy Veins import that was cut short goes on at the next start, or from The Forge > Imports"; then rm -f "$cnf"; return 0; fi
    rm -f "$cnf"
    say "Icy Veins: going on with the import that was cut short (log in data/source-icyveins.log)"
    while :; do
        if as_www php "$ROOT/tools/source-import.php" icyveins --resume --log >/dev/null 2>&1; then rc=0; else rc=$?; fi
        [ "$rc" -eq 3 ] || break
        sleep 300   # an analysis runs, or the website started the import again: look again in 5 minutes
    done
    tail -n 1 "$DATA/source-icyveins.log" 2>/dev/null | sed 's/^/[forever-tracker] Icy Veins: /'
}

# Every answer the outside sources' files hold, in the tracker's table ft_source_answers (app/sourceanswers.php,
# docs/SOURCES.md): the first start reads them all, later ones only what each source's files gained since.
answers_table() {
    if ! mysql_wait "the answers table is filled at the next start"; then rm -f "$cnf"; return 0; fi
    rm -f "$cnf"
    as_www php "$ROOT/tools/source-answers.php" backfill 2>&1 | tail -n 1 | sed 's/^/[forever-tracker] answers table: /' || true
}

# In the background, one after the other: the first analysis, then the import a restart cut short.
STARTED="/tmp/forever-tracker-started"   # the start's own analysis is over (or there was none): the client check may begin
rm -f "$STARTED"
start_work() {
    if [ "${FT_ANALYSE_ON_START:-new-build}" != "never" ]; then
        first_run &
        wait $! || true   # whatever became of the analysis, the import below does not depend on it
    fi
    : > "$STARTED"
    answers_table
    icyveins_resume
}
start_work &

# AtlasLoot Classic Forever is updated almost daily on CurseForge: every FT_ATLASLOOT_EVERY_HOURS (0 = never) the
# newest file is checked and, when it is new, imported as a card for the last analysis' gaps (nothing is applied). The
# import waits by itself while an analysis runs, or while the website imports AtlasLoot (it holds the same lock): the
# command then exits 3.
atlasloot_watch() {
    case "${FT_ATLASLOOT_EVERY_HOURS:-6}" in ''|*[!0-9]*|?????*) say "FT_ATLASLOOT_EVERY_HOURS must be a whole number up to 9999: no AtlasLoot check"; return ;; esac
    hours="$(expr "${FT_ATLASLOOT_EVERY_HOURS:-6}" + 0 || true)"   # expr exits 1 when the sum is 0
    if [ "$hours" -eq 0 ]; then say "FT_ATLASLOOT_EVERY_HOURS=0: no AtlasLoot check"; return; fi
    log="$DATA/source-atlasloot.log"
    sleep 900
    while :; do
        nap=$((hours * 3600))
        if as_www php "$ROOT/tools/source-import.php" atlasloot --if-new --log >/dev/null 2>&1; then rc=0; else rc=$?; fi
        if [ "$rc" -eq 3 ]; then
            say "AtlasLoot: an analysis or another AtlasLoot import is running: checked again in 15 minutes"
            nap=900
        else
            tail -n 1 "$log" 2>/dev/null | sed 's/^/[forever-tracker] AtlasLoot: /'
        fi
        sleep "$nap"
    done
}
atlasloot_watch &

# QuestieDB (its drops, docs/SOURCES.md): every FT_QUESTIE_EVERY_HOURS (0 = never) its master branch's newest commit is checked and,
# when it is new, imported as a card (applied as every card is, [imports] auto_apply). Exit 3: an analysis or another
# QuestieDB import is running, checked again in 15 minutes.
questie_watch() {
    case "${FT_QUESTIE_EVERY_HOURS:-6}" in ''|*[!0-9]*|?????*) say "FT_QUESTIE_EVERY_HOURS must be a whole number up to 9999: no QuestieDB check"; return ;; esac
    hours="$(expr "${FT_QUESTIE_EVERY_HOURS:-6}" + 0 || true)"
    if [ "$hours" -eq 0 ]; then say "FT_QUESTIE_EVERY_HOURS=0: no QuestieDB check"; return; fi
    log="$DATA/source-questie.log"
    sleep 1200
    while :; do
        nap=$((hours * 3600))
        if as_www php "$ROOT/tools/source-import.php" questie --if-new --log >/dev/null 2>&1; then rc=0; else rc=$?; fi
        if [ "$rc" -eq 3 ]; then
            say "QuestieDB: an analysis or another QuestieDB import is running: checked again in 15 minutes"
            nap=900
        else
            tail -n 1 "$log" 2>/dev/null | sed 's/^/[forever-tracker] QuestieDB: /'
        fi
        sleep "$nap"
    done
}
questie_watch &

# warcraft.wiki.gg (its Forever pages, docs/SOURCES.md): every FT_WIKI_EVERY_HOURS (0 = never) the pages are read again
# through the wiki's API and made into a card (about seventy requests, one a second). Exit 3: an analysis or another
# wiki import is running, checked again in 15 minutes.
wiki_watch() {
    case "${FT_WIKI_EVERY_HOURS:-24}" in ''|*[!0-9]*|?????*) say "FT_WIKI_EVERY_HOURS must be a whole number up to 9999: no wiki check"; return ;; esac
    hours="$(expr "${FT_WIKI_EVERY_HOURS:-24}" + 0 || true)"
    if [ "$hours" -eq 0 ]; then say "FT_WIKI_EVERY_HOURS=0: no wiki check"; return; fi
    log="$DATA/source-wiki.log"
    sleep 1800
    while :; do
        nap=$((hours * 3600))
        if as_www php "$ROOT/tools/source-import.php" wiki --if-new --log >/dev/null 2>&1; then rc=0; else rc=$?; fi
        if [ "$rc" -eq 3 ]; then
            say "warcraft.wiki.gg: an analysis or another wiki import is running: checked again in 15 minutes"
            nap=900
        else
            tail -n 1 "$log" 2>/dev/null | sed 's/^/[forever-tracker] warcraft.wiki.gg: /'
        fi
        sleep "$nap"
    done
}
wiki_watch &

# ForeverChanges (foreverchanges.pro): every FT_FOREVERCHANGES_EVERY_HOURS (0 = never) a visit of the site reads up
# to [foreverchanges] limit files, what the last analysis lacks first, then the rest of the site, and makes a card from everything kept (nothing
# is applied). It waits while an analysis runs, or while the website runs a visit (the same lock): the command then
# exits 3. A visit the site stopped (a refusal) is said in the log and tried again at the next turn, not sooner.
foreverchanges_watch() {
    case "${FT_FOREVERCHANGES_EVERY_HOURS:-6}" in ''|*[!0-9]*|?????*) say "FT_FOREVERCHANGES_EVERY_HOURS must be a whole number up to 9999: no ForeverChanges visit"; return ;; esac
    hours="$(expr "${FT_FOREVERCHANGES_EVERY_HOURS:-6}" + 0 || true)"
    if [ "$hours" -eq 0 ]; then say "FT_FOREVERCHANGES_EVERY_HOURS=0: no ForeverChanges visit"; return; fi
    log="$DATA/source-foreverchanges.log"
    sleep 1800
    while :; do
        nap=$((hours * 3600))
        if analysis_running; then
            nap=900
        else
            if as_www php "$ROOT/tools/source-import.php" foreverchanges --log >/dev/null 2>&1; then rc=0; else rc=$?; fi
            if [ "$rc" -eq 3 ]; then
                say "ForeverChanges: another visit is running: tried again in 15 minutes"
                nap=900
            else
                tail -n 1 "$log" 2>/dev/null | sed 's/^/[forever-tracker] ForeverChanges: /'
            fi
        fi
        sleep "$nap"
    done
}

# The official client from Blizzard's own servers (docs/CLIENT.md): every FT_CLIENT_EVERY_HOURS (0 = never) the version
# server is asked which build is live. A newer build than the newest snapshot is read from the CDN and stored, and so
# is the stored build again once a key it was waiting for is published (unreleased content opens with time). Then the
# analysis runs, so the report compares the server with what players' clients hold today. The check itself is two small
# requests; reading a build is a few hundred MB, once a build.
analysis_running() {
    # a log without its end mark that was written to in the last ten minutes: an analysis (the website's or ours)
    [ -f "$DATA/analysis.log" ] && ! grep -q '^FT-END' "$DATA/analysis.log" && [ -n "$(find "$DATA/analysis.log" -mmin -10 2>/dev/null)" ]
}
client_watch() {
    case "${FT_CLIENT_EVERY_HOURS:-6}" in ''|*[!0-9]*|?????*) say "FT_CLIENT_EVERY_HOURS must be a whole number up to 9999: no client check"; return ;; esac
    hours="$(expr "${FT_CLIENT_EVERY_HOURS:-6}" + 0 || true)"
    if [ "$hours" -eq 0 ]; then say "FT_CLIENT_EVERY_HOURS=0: the client is not checked on Blizzard's servers"; return; fi
    clog="$DATA/client.log"
    # after the start's own analysis, not a fixed time after the start: a minute once it is over (two hours at most)
    waited=0
    while [ ! -f "$STARTED" ] && [ "$waited" -lt 7200 ]; do sleep 15; waited=$((waited + 15)); done
    sleep 60
    while :; do
        nap=$((hours * 3600))
        if analysis_running; then
            nap=900
        else
            if as_www python3 -X utf8 -u "$ROOT/tools/tracker.py" fetch > "$clog" 2>&1; then rc=0; else rc=$?; fi
            tail -n 1 "$clog" 2>/dev/null | sed 's/^/[forever-tracker] /'
            # Blizzard's hotfixes of the live build (the public cache is refreshed daily): stored with its snapshot
            if as_www python3 -X utf8 -u "$ROOT/tools/tracker.py" hotfixes >> "$clog" 2>&1; then hrc=0; else hrc=$?; fi
            tail -n 1 "$clog" 2>/dev/null | sed 's/^/[forever-tracker] /'
            if [ "$hrc" -eq 0 ]; then
                rc=0
                # new hotfixes may hand out a key the stored build waits for: it is read again at once when they do
                as_www python3 -X utf8 -u "$ROOT/tools/tracker.py" fetch >> "$clog" 2>&1 || true
            fi
            # the builds that came before the newest snapshot, back to the first beta: each is read once, for the
            # changelog (the first time that is every one of them: a few minutes). And once, the original game the
            # first beta build is compared with (docs/VANILLA.md)
            if as_www python3 -X utf8 -u "$ROOT/tools/tracker.py" history >> "$clog" 2>&1; then rc=0; fi
            tail -n 1 "$clog" 2>/dev/null | sed 's/^/[forever-tracker] /'
            if [ "$rc" -eq 0 ] && ! analysis_running; then
                alog="$DATA/analysis.log"
                steps="analyse"; [ "${FT_LOCATE:-1}" = "1" ] && steps="$steps locate"
                for step in $steps; do
                    date +%s > "$DATA/analysis.state"; chown www-data:www-data "$DATA/analysis.state"
                    : > "$alog"; chown www-data:www-data "$alog"
                    say "client: $step after a new build or new hotfixes (log in data/analysis.log)"
                    case "$step" in
                        analyse) if [ "${FT_WOWHEAD:-1}" = "1" ]; then set -- analyse --wowhead; else set -- analyse; fi ;;
                        *) set -- "$step" ;;
                    esac
                    if as_www python3 -X utf8 -u "$ROOT/tools/tracker.py" "$@" >> "$alog" 2>&1; then ok=1; else ok=0; fi
                    echo FT-END >> "$alog"
                    tail -n 3 "$alog" | sed 's/^/[forever-tracker]   /'
                    [ "$ok" = "1" ] || { say "client: $step failed (full log: data/analysis.log)"; break; }
                done
            fi
        fi
        sleep "$nap"
    done
}
client_watch &
foreverchanges_watch &

exec docker-php-entrypoint "$@"
