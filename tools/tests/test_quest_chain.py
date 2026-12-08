"""python -m unittest discover -s tools/tests"""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))

from ft import questchain  # noqa: E402

ISSUES, FIX_PREV, FIX_CRUMB = 2, 14, 15


def run(quests, addon=None, pages=None, starters=None, item_starts=None, item_sources=None, visible=None, players=None, replaced=None):
    rows, counts = questchain.compare(set(quests), addon or {}, pages or {}, starters if starters is not None else {q: True for q in quests},
                                      item_starts or {}, item_sources or {}, {}, visible, players, replaced)
    return {r[0]: r for r in rows}, counts


class WowheadChain(unittest.TestCase):
    def test_the_headings_as_sets(self):
        wh = questchain.wowhead_chain(20, {'series': [10, 0, 30], 'requires-any': [5, 6], 'requires': [7], 'disables': [8],
                                           'quick-breadcrumb-for': [9], 'opens-quests': [11]})
        self.assertEqual((wh['prev'], wh['next']), (10, 30))
        self.assertEqual((wh['requires'], wh['any'], wh['disables'], wh['breadcrumb'], wh['opens']), ({7}, {5, 6}, {8}, {9}, {11}))

    def test_first_and_last_of_a_series(self):
        self.assertEqual(questchain.wowhead_chain(10, {'series': [0, 30]})['prev'], 0)
        self.assertEqual(questchain.wowhead_chain(30, {'series': [10, 0]})['next'], 0)


class SeriesSteps(unittest.TestCase):
    def test_every_quest_of_the_steps_around_it(self):
        wh = questchain.wowhead_chain(20, {'series': [10, 0, 30], 'series-steps': [[10, 11], [0, 21], [30]]})
        self.assertEqual((wh['prev_all'], wh['beside'], wh['next_all']), ({10, 11}, {21}, {30}))
        wh = questchain.wowhead_chain(20, {'series': [10, 0, 30]})   # read before record v10: one quest a step
        self.assertEqual((wh['prev_all'], wh['beside'], wh['next_all']), ({10}, set(), {30}))

    def test_any_quest_of_the_step_before_and_beside_is_no_finding(self):
        pages = {2: {'series': [1, 0, 3], 'series-steps': [[1, 5], [0, 4], [3]]}}
        rows, _ = run([1, 2, 3, 4, 5], addon={2: (5, 0, 0, 0)}, pages=pages)
        self.assertNotIn(2, rows)
        rows, _ = run([1, 2, 3, 4, 5], addon={2: (4, 4, 0, 0)}, pages=pages)   # beside it: Wowhead gives no order
        self.assertNotIn(2, rows)

    def test_another_characters_quest_in_the_series_says_nothing(self):
        # Moonglade for the new races: Wowhead's series has the Tauren druid's quest before it
        players = {5926: (32, 1024), 94911: (1 << 33, 1024), 94913: (1 << 33, 1024), 5930: (32, 1024)}
        rows, _ = run([5926, 94911, 94913, 5930], addon={94913: (94911, 0, 0, 0)}, pages={94913: {'series': [5926, 0, 5930]}}, players=players)
        self.assertNotIn(94913, rows)
        rows, _ = run([5926, 94911, 94913, 5930], addon={94913: (0, 0, 0, 0)}, pages={94913: {'series': [5926, 0, 5930]}}, players=players)
        self.assertNotIn(94913, rows)   # no prev_missing either
        # all races (0 or every bit) share with anyone
        rows, _ = run([1, 2, 9], addon={2: (9, 0, 0, 0)}, pages={2: {'series': [1, 0]}}, players={1: (0, 0), 2: ((1 << 64) - 1, 4), 9: (0, 0)})
        self.assertEqual(rows[2][ISSUES], 'prev')


    def test_a_series_quest_the_server_lacks_says_nothing(self):
        # The Ancient Hilt: Wowhead's series has a hidden quest before it that the server does not have
        rows, _ = run([93161, 98372], addon={93161: (98372, 0, 0, 0)}, pages={93161: {'series': [93173, 0]}})
        self.assertNotIn(93161, rows)
        rows, _ = run([93161], addon={93161: (0, 0, 0, 0)}, pages={93161: {'series': [93173, 0]}})
        self.assertNotIn(93161, rows)   # no prev_missing either


class Compare(unittest.TestCase):
    def test_a_next_quest_only_its_own_page_can_deny(self):
        # A Donation of Wool: the turn-ins of a group open the same quest; their own pages name nothing after them
        rows, _ = run([7791, 7793, 7795], addon={7791: (0, 7795, -7791, 0), 7793: (0, 7795, -7791, 0)}, pages={7791: {}, 7793: {'requires': [5]}})
        self.assertNotIn(7791, rows)
        self.assertNotIn('next', rows[7793][ISSUES])   # its own requirement is another matter
        # the opened quest's page, read with a chain that does not name it: a finding
        rows, _ = run([1, 2, 3], addon={1: (0, 2, 0, 0)}, pages={1: {'requires': [3]}, 2: {'requires': [3]}})
        self.assertIn('next', rows[1][ISSUES])

    def test_disables_of_the_other_faction_say_nothing(self):
        # Warsong Gulch marks: Wowhead's Disables names the Horde copies of an Alliance quest's group
        players = {8372: (1, 0), 8399: (1, 0), 8386: (2, 0), 8404: (2, 0)}
        rows, _ = run([8372, 8399, 8386, 8404], addon={8372: (0, 0, 8372, 0), 8399: (0, 0, 8372, 0)},
                      pages={8372: {'disables': [8386, 8399, 8404]}}, players=players)
        self.assertNotIn(8372, rows)

    def test_a_gate_kept_on_the_quest_before_is_a_gate(self):
        # Milly Osworth: 33 and 18 (ExclusiveGroup -18) both name 3903 as their NextQuestID; Wowhead requires 33
        addon = {33: (0, 3903, -18, 0), 18: (0, 3903, -18, 0), 3903: (0, 0, 0, 0)}
        rows, _ = run([18, 33, 3903], addon=addon, pages={3903: {'requires': [33]}})
        self.assertNotIn(3903, rows)
        # a quest in the log is no NextQuestID gate: that one is still written
        rows, _ = run([1, 2], addon={1: (0, 2, 0, 0), 2: (0, 0, 0, 0)}, pages={2: {'requires-in-progress': [1]}})
        self.assertEqual(rows[2][FIX_PREV], -1)

    def test_a_gate_wowhead_does_not_name(self):
        # Saving Marshal Ryan: the server waits for a quest only a rare item starts; Wowhead requires another
        rows, counts = run([94885, 94887, 94880], addon={94887: (94885, 0, 0, 0), 94885: (0, 0, 0, 0)},
                           pages={94887: {'requires': [94880]}}, starters={94887: True, 94880: True},
                           item_starts={94885: [266427]}, item_sources={266427: 1.0})
        row = rows[94887]
        self.assertEqual(row[ISSUES], 'prev,prev_item_started')
        self.assertEqual(row[FIX_PREV], 94880)
        self.assertEqual(rows[94885][ISSUES], 'start_item_rare')
        self.assertEqual(counts['prev'], 1)

    def test_the_same_gate_is_no_finding(self):
        rows, _ = run([1, 2], addon={2: (1, 0, 0, 0)}, pages={2: {'series': [1, 0]}})
        self.assertNotIn(2, rows)
        rows, _ = run([1, 2], addon={2: (-1, 0, 0, 0)}, pages={2: {'requires': [1]}})   # below 0: in the log, the same quest
        self.assertNotIn(2, rows)

    def test_a_missing_gate_and_a_gate_wowhead_has_not(self):
        rows, _ = run([1, 2, 3, 9], addon={2: (0, 0, 0, 0), 3: (1, 0, 0, 0)}, pages={2: {'requires': [1]}, 3: {'series': [0, 9]}})
        self.assertEqual((rows[2][ISSUES], rows[2][FIX_PREV]), ('prev_missing', 1))
        self.assertEqual((rows[3][ISSUES], rows[3][FIX_PREV]), ('prev_extra', None))   # nothing plain enough to write

    def test_a_page_with_no_chain_says_nothing_of_a_gate(self):
        rows, _ = run([1, 3], addon={3: (1, 0, 0, 0)}, pages={3: {}})
        self.assertNotIn(3, rows)

    def test_requires_in_progress_is_a_gate_in_the_log(self):
        rows, _ = run([1, 2], addon={2: (-1, 0, 0, 0)}, pages={2: {'requires-in-progress': [1]}})
        self.assertNotIn(2, rows)
        rows, _ = run([1, 2], addon={2: (0, 0, 0, 0)}, pages={2: {'requires-in-progress': [1]}})
        self.assertEqual((rows[2][ISSUES], rows[2][FIX_PREV]), ('prev_missing', -1))
        rows, _ = run([1, 2], addon={2: (1, 0, 0, 0)}, pages={2: {'requires-in-progress': [1]}})   # done, not in the log
        self.assertEqual(rows[2][FIX_PREV], -1)

    def test_unlocks_is_what_it_opens_and_storyline_is_not_its_chain(self):
        wh = questchain.wowhead_chain(1, {'unlocks': [2], 'unlocks-on-accept': [3], 'storyline': [4]})
        self.assertEqual((wh['opens'], wh['requires']), ({2, 3}, set()))
        rows, _ = run([1, 2], addon={1: (0, 2, 0, 0)}, pages={1: {'unlocks': [2]}})
        self.assertNotIn(1, rows)

    def test_no_fix_without_an_addon_row_or_with_a_choice(self):
        rows, _ = run([1, 2, 3], pages={2: {'requires': [1]}})
        self.assertIsNone(rows[2][FIX_PREV])
        rows, _ = run([1, 2, 3, 4], addon={4: (0, 0, 0, 0)}, pages={4: {'requires-any': [1, 2]}})
        self.assertIsNone(rows[4][FIX_PREV])

    def test_a_page_read_before_the_chain_says_nothing(self):
        rows, _ = run([1, 2], addon={2: (1, 0, 0, 0)})
        self.assertNotIn(2, rows)

    def test_next_exclusive_and_breadcrumb(self):
        rows, _ = run([1, 2, 3, 4, 5], addon={1: (0, 3, 7, 0), 4: (0, 0, 7, 0), 5: (0, 0, 0, 0)},
                      pages={1: {'series': [0, 2], 'disables': [4, 5]}, 3: {}, 5: {'quick-breadcrumb-for': [2]}})
        self.assertEqual(rows[1][ISSUES], 'next,exclusive')
        self.assertEqual((rows[5][ISSUES], rows[5][FIX_CRUMB]), ('breadcrumb', 2))
        # Wowhead silent on both sides (nothing after this one, nothing before the next): the server's own gate
        rows, _ = run([1, 3], addon={1: (0, 3, 0, 0)}, pages={1: {}, 3: {}})
        self.assertNotIn(1, rows)
        # nothing after this one, but the next one's page names another quest before it: a finding
        rows, _ = run([1, 2, 3], addon={1: (0, 3, 0, 0)}, pages={1: {}, 3: {'requires': [2]}})
        self.assertEqual(rows[1][ISSUES], 'next')
        # the quest NextQuestID names says this one comes before it: no finding
        rows, _ = run([1, 3], addon={1: (0, 3, 0, 0)}, pages={1: {}, 3: {'requires': [1]}})
        self.assertNotIn(1, rows)

    def test_who_starts_it(self):
        rows, _ = run([1, 2, 3, 4], starters={2: False}, item_starts={3: [30], 4: [40]}, item_sources={40: 100.0}, visible={1, 2, 3, 4})
        self.assertEqual(rows[1][ISSUES], 'no_starter')
        self.assertEqual(rows[2][ISSUES], 'starter_not_spawned')
        self.assertEqual(rows[3][ISSUES], 'start_item_no_source')
        self.assertNotIn(4, rows)
        rows, _ = run([1], starters={}, visible=set())   # a quest Wowhead names no starter for: no finding
        self.assertNotIn(1, rows)


    def test_an_original_quest_given_again_under_a_new_id_is_no_finding(self):
        # Tier 0.5: 8905 from the old Deliana (stands nowhere), 84155 the live copy (Deliana 230319 stands)
        names = {8905: 'An Earnest Proposition', 84155: 'An  earnest proposition', 8913: 'An Earnest Proposition',
                 8946: 'Proof of Life', 9000: 'Saving the Best for Last'}
        starters = {8905: False, 84155: True, 8913: False, 8946: False}
        players = {8905: (8, 1024), 84155: (8, 1024), 8913: (2, 1024), 8946: (0, 0)}
        found = questchain.replaced_copies(set(names), names, starters, players, 60000)
        self.assertEqual(found, {8905: 84155})      # 8913 is another character's (orc), 8946 has no live copy
        players[8913] = (0, 1024)
        self.assertEqual(questchain.replaced_copies(set(names), names, starters, players, 60000), {8905: 84155, 8913: 84155})
        starters[8905] = True                       # the old copy still given in the world: both stay
        self.assertNotIn(8905, questchain.replaced_copies(set(names), names, starters, players, 60000))
        rows, _ = run([8905, 84155], starters={8905: False, 84155: True}, visible={8905}, replaced={8905: 84155})
        self.assertNotIn(8905, rows)
        rows, _ = run([8905, 84155], starters={8905: False, 84155: True}, visible={8905})
        self.assertEqual(rows[8905][ISSUES], 'starter_not_spawned')


if __name__ == '__main__':
    unittest.main()
