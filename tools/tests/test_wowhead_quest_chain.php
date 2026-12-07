<?php
// A quest page's chain (crawler record v8): kept in the cache, turned into the snapshot's 'quest_chain' facts, and the
// quests Forever added queued again until their page is held with it; the chain check's fixes the card may set.
require __DIR__ . '/helpers.php';
ft_test_boot();
require FT_APP . '/wowheadpages.php';

$now = time();
$record = ['kind' => 'quest', 'id' => 94887, 'fetched' => $now, 'v' => 8, 'status' => 'ok', 'quick' => [], 'tabs' => [],
    'chain' => ['series' => [94885, 0, 94890], 'requires' => [94880], 'requires-any' => [5, 6], 'disables' => [94886], 'quick-breadcrumb-for' => [94899], 'screenshots' => [1]]];
$clean = wowhead_pages_clean($record);
check(($clean['chain'] ?? null) === $record['chain'], 'the cache keeps a quest page\'s chain, numbers only');
check(!isset(wowhead_pages_clean(['chain' => ['requires' => ['a name']]] + $record)['chain']), 'a chain with words in it is not kept');

$facts = wowhead_pages_chain_facts([$clean]);
check($facts === [[94887, 94885, 'prev'], [94887, 94890, 'next'], [94887, 94880, 'requires'], [94887, 5, 'any'], [94887, 6, 'any'], [94887, 94886, 'disables'], [94887, 94899, 'breadcrumb']],
    'the chain as facts: the series around it, what it requires, closes and leads to; a heading of no meaning is left out');
check(wowhead_pages_chain_facts([['id' => 1, 'chain' => ['requires-in-progress' => [2], 'unlocks' => [3], 'unlocks-on-accept' => [4], 'storyline' => [5]]]])
    === [[1, 2, 'in_log'], [1, 3, 'opens'], [1, 4, 'opens']], 'In Progress is a quest in the log, Unlocks what it opens, Storyline not its chain');
check(wowhead_pages_chain_facts([['id' => 1, 'chain' => ['series' => [2, 3]]], ['id' => 2]]) === [], 'a series without the page\'s own quest, a page without a chain: nothing');
$steps = wowhead_pages_clean(['chain' => ['series' => [10, 0, 30], 'series-steps' => [[10, 11], [0, 21], [30]]]] + $record);
check(($steps['chain']['series-steps'] ?? null) === [[10, 11], [0, 21], [30]], 'the cache keeps every quest of each series step (record v10)');
check(wowhead_pages_chain_facts([['id' => 20] + $steps]) === [[20, 10, 'prev'], [20, 11, 'prev'], [20, 30, 'next']],
    'a series step of two quests side by side: both are the quests before it');
$snapshot = snapshot_facts(['quest_chain' => $facts]);
check(isset($snapshot['quest_chain|-|94887|94880']) && count($snapshot) === 7, 'the snapshot keeps them as facts of their own');

$pages = [1 => ['id' => 1, 'fetched' => $now, 'status' => 'ok', 'v' => 8], 2 => ['id' => 2, 'fetched' => $now, 'status' => 'ok', 'v' => 7],
          3 => ['id' => 3, 'fetched' => $now, 'status' => 'missing', 'v' => 5], 4 => ['id' => 4, 'fetched' => 1, 'status' => 'ok', 'v' => 8]];
check(wowhead_pages_new_quests_queue([1, 2, 3, 4, 5], $pages) === [2, 4, 5], 'read again: held from before v8, due again, never read; a page Wowhead has not stays missing until due');

$op = fn(string $set, array $rows) => ['db' => 'world', 'table' => 'quest_template_addon', 'columns' => ['ID', $set], 'match' => ['ID'], 'set' => $set, 'rows' => $rows];
$kept = array_map(fn($o) => $o['set'], source_quest_changes(['changes' => [$op('PrevQuestID', [[94887, 94880]]), $op('BreadcrumbForQuestId', [[5, 2]]), $op('ExclusiveGroup', [[5, 2]]), $op('ScriptName', [[5, 'x']])]]));
check($kept === ['PrevQuestID', 'BreadcrumbForQuestId'], 'a card may set the quest a quest waits for and the one it leads to, nothing else of quest_template_addon');

ft_test_done();
