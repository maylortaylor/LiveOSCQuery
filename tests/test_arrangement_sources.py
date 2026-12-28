# SPDX-FileCopyrightText: 2026 Julien Bayle
# SPDX-License-Identifier: MIT
"""Song.cue_points (locators) and Track.arrangement_clips with Clip.start_time
/end_time: both already generic properties in app/lom_table.json, but
neither was ever exercised by a test or built from a real Live set
(Song.CuePoint's table entry carries "instances_read": 0 -- the set used to
build the table had no locators). This proves the generic Model builds,
follows and updates both subtrees the same way it does every other
LOM list, and that two arrangement clips sharing a name (a repeated
"chorus", as in a real song) stay distinct, addressable nodes in time
order rather than merging.

    .venv/bin/python -m unittest discover tests
"""

import os
import queue
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "tools"))
import live as livectl  # noqa: E402

livectl.vendor_paths()

from app.introspect import class_name  # noqa: E402
from app.live import LiveSide  # noqa: E402
from app.lom import Model  # noqa: E402


class Obj:
    """A Live object: a pointer, a parent, and listeners per property."""

    count = 0

    def __init__(self, parent=None, **values):
        Obj.count += 1
        self._live_ptr = Obj.count
        self.canonical_parent = parent
        self.heard = {}
        self.__dict__.update(values)

    def __getattr__(self, name):
        if name.startswith("add_") and name.endswith("_listener"):
            return lambda callback: self.heard.setdefault(name[4:-9], []).append(callback)
        if name.startswith("remove_") and name.endswith("_listener"):
            return lambda callback: self.heard[name[7:-9]].remove(callback)
        raise AttributeError(name)

    def change(self, name, value):
        """As Live does: the value, then the listeners."""
        setattr(self, name, value)
        for callback in list(self.heard.get(name, ())):
            callback()


class Song(Obj):
    pass


class Track(Obj):
    pass


class CuePoint(Obj):
    def jump(self):
        pass


class Clip(Obj):
    pass


def prop(settable=True, observe=True):
    return {"set": settable, "observe": observe, "doc": ""}


TABLE = {"classes": {
    class_name(Song): {"properties": {"tempo": prop(), "tracks": prop(False), "cue_points": prop(False)},
                       "functions": {}},
    class_name(Track): {"properties": {"name": prop(), "arrangement_clips": prop(False)}, "functions": {}},
    class_name(CuePoint): {"properties": {"name": prop(), "time": prop(False)},
                           "functions": {"jump": {"signature": "jump() -> None :",
                                                  "parameters": {"required": [], "optional": [], "returns": "None"},
                                                  "doc": ""}}},
    class_name(Clip): {"properties": {"name": prop(), "start_time": prop(False), "end_time": prop(False)},
                       "functions": {}},
}}


class Server:
    """What Live's side gives the server."""

    def __init__(self):
        self.values, self.fresh, self.batches, self.applied = [], {}, [], []

    def from_live(self, address, values, number=0):
        self.values.append((address, values, number))

    def applied_write(self, write, values):
        self.applied.append((write.address, values, write.number, write.client))

    def set_fresh(self, address, fresh):
        self.fresh[address] = fresh

    def apply_tree(self, batch):
        self.batches.append(batch)


class ArrangementSources(unittest.TestCase):
    def setUp(self):
        self.song = Song(tempo=120.0)
        self.track = Track(self.song, name="SONG PARTS ❌ dont delete")
        self.song.tracks = [self.track]
        self.verse = CuePoint(self.song, name="Verse", time=16.0)
        self.chorus = CuePoint(self.song, name="Chorus", time=32.0)
        self.song.cue_points = [self.verse, self.chorus]
        # two clips sharing a name, as a real repeating song section does
        self.clip_a = Clip(self.track, name="chorus", start_time=0.0, end_time=64.0)
        self.clip_b = Clip(self.track, name="chorus", start_time=64.0, end_time=96.0)
        self.track.arrangement_clips = [self.clip_a, self.clip_b]
        self.logged = []
        self.model = Model(lambda: self.song, self.logged.append, table=TABLE)
        self.server = Server()
        self.inbox = queue.SimpleQueue()
        self.live = LiveSide(self.model, self.server, self.logged.append, self.inbox)
        self.first = self.model.build()

    def ask(self, *item):
        self.inbox.put(item + (self.model.generation,))
        self.live.tick()

    def leaves(self, batch=None):
        return {leaf[0]: leaf for leaf in (batch if batch is not None else self.first)["leaves"]}

    def test_cue_points_build_as_a_list_under_song_in_time_order(self):
        leaves = self.leaves()
        self.assertEqual(leaves["/live/cue_points/0/name"][8], "Verse")
        self.assertEqual(leaves["/live/cue_points/0/time"][8], 16.0)
        self.assertEqual(leaves["/live/cue_points/1/name"][8], "Chorus")
        self.assertEqual(leaves["/live/cue_points/1/time"][8], 32.0)

    def test_cue_point_time_is_read_only_name_is_not(self):
        leaves = self.leaves()
        self.assertTrue(leaves["/live/cue_points/0/time"][2])      # Live refuses to set a CuePoint's time
        self.assertFalse(leaves["/live/cue_points/0/name"][2])

    def test_arrangement_clips_build_under_their_track_with_repeated_names_kept_distinct(self):
        leaves = self.leaves()
        base = "/live/tracks/0/arrangement_clips"
        self.assertEqual(leaves[f"{base}/0/name"][8], "chorus")
        self.assertEqual(leaves[f"{base}/0/start_time"][8], 0.0)
        self.assertEqual(leaves[f"{base}/0/end_time"][8], 64.0)
        self.assertEqual(leaves[f"{base}/1/name"][8], "chorus")     # same name, second instance
        self.assertEqual(leaves[f"{base}/1/start_time"][8], 64.0)
        self.assertEqual(leaves[f"{base}/1/end_time"][8], 96.0)
        self.assertTrue(leaves[f"{base}/0/start_time"][2])     # read-only, as Live gives no setter for it
        self.assertTrue(leaves[f"{base}/0/end_time"][2])

    def test_a_listened_cue_point_name_reports_and_updates(self):
        self.ask("listen", "/live/cue_points/0/name", True, 1, "LISTEN")
        self.assertEqual(self.server.values[-1], ("/live/cue_points/0/name", ("Verse",), 0))
        self.verse.change("name", "Pre-chorus")
        self.assertEqual(self.server.values[-1], ("/live/cue_points/0/name", ("Pre-chorus",), 0))

    def test_cue_points_follow_the_song_when_one_is_added(self):
        new = CuePoint(self.song, name="Bridge", time=48.0)
        self.song.change("cue_points", [self.verse, self.chorus, new])
        self.live.tick()
        batch = self.server.batches[-1]
        self.assertIn("/live/cue_points/2", batch["added"])
        self.assertEqual(self.leaves(batch)["/live/cue_points/2/name"][8], "Bridge")

    def test_cue_points_follow_the_song_when_one_is_removed(self):
        # drop the last one so this only exercises removal, not the rename
        # machinery (already covered for tracks in test_model.py)
        self.song.change("cue_points", [self.verse])
        self.live.tick()
        batch = self.server.batches[-1]
        self.assertIn("/live/cue_points/1", batch["removed"])
        self.assertIs(self.model.nodes["/live/cue_points/0"].obj, self.verse)

    def test_arrangement_clips_follow_the_track_when_resized(self):
        self.ask("listen", "/live/tracks/0/arrangement_clips/1/end_time", True, 1, "LISTEN")
        self.clip_b.change("end_time", 128.0)
        self.assertEqual(self.server.values[-1], ("/live/tracks/0/arrangement_clips/1/end_time", (128.0,), 0))


if __name__ == "__main__":
    unittest.main()
