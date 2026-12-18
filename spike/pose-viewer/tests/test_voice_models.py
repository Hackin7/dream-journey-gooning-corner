import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server


class VoiceModelTests(unittest.TestCase):
    def test_only_complete_local_pairs_are_advertised(self):
        with (
            tempfile.TemporaryDirectory() as root,
            patch.object(server, "WORK", Path(root)),
        ):
            gpt, sovits = server.model_paths("dj-v1")
            gpt.parent.mkdir(parents=True)
            gpt.touch()
            self.assertNotIn("dj-v1", server.available_models())
            sovits.touch()
            self.assertIn("dj-v1", server.available_models())
            with self.assertRaises(ValueError):
                server.model_paths("../untrusted")

    def test_switch_invalidates_reference_and_recovers_after_failure(self):
        engine = Mock(prompt_cache={"ref_audio_path": "old.wav"})
        with (
            patch.object(server, "WORK", Path("work")),
            patch.object(server, "ENGINE", engine),
            patch.object(server, "ACTIVE_MODEL", "original"),
        ):
            server.select_model("dj-v1")
            server.select_model("dj-v1")
            engine.init_t2s_weights.assert_called_once()
            engine.init_vits_weights.assert_called_once()
            self.assertIsNone(engine.prompt_cache["ref_audio_path"])
            engine.init_vits_weights.side_effect = RuntimeError("load failed")
            with self.assertRaises(RuntimeError):
                server.select_model("original")
            self.assertIsNone(server.ACTIVE_MODEL)
            engine.init_vits_weights.side_effect = None
            server.select_model("dj-v1")
            self.assertEqual(engine.init_t2s_weights.call_count, 3)
            self.assertEqual(server.ACTIVE_MODEL, "dj-v1")
