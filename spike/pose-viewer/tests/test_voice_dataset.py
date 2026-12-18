import json
from pathlib import Path
import sys
import tempfile
import unittest
import wave
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'tools' / 'voice'))
from voice_dataset import dataset_root, records, save_labels, reference_for, style_references
from build_dataset import migrate_annotations, wav_pcm_digest

class VoiceDatasetTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.work = Path(self.temp.name)
        root = dataset_root(self.work)
        (root/'clips').mkdir(parents=True)
        (root/'clips/a.wav').write_bytes(b'RIFF')
        self.item = dict(id='a',audio='clips/a.wav',text='original auto text',style='unlabelled',speaker='unverified',approved=False,duration=5)
        (root/'manifest.jsonl').write_text(json.dumps(self.item)+'\n',encoding='utf-8')
    def label(self, **kwargs):
        return dict(text='corrected Japanese text',style='calm',speaker='dream_journey',approved=True,**kwargs)
    def test_save_and_select_corrected_reference(self):
        save_labels(self.work, {'a':self.label()})
        path,text=reference_for(self.work,'calm')
        self.assertEqual(text,'corrected Japanese text')
        self.assertEqual(path.name,'a.wav')
        self.assertTrue(records(self.work)[0]['approved'])
        self.assertIn('corrected Japanese text',(dataset_root(self.work)/'gpt-sovits.reviewed.list').read_text())
    def test_unverified_speaker_cannot_be_approved(self):
        data=self.label();data['speaker']='unverified'
        with self.assertRaises(ValueError):save_labels(self.work,{'a':data})
        self.assertFalse((dataset_root(self.work)/'annotations.json').exists())
    def test_unknown_id_and_emotion_are_rejected(self):
        with self.assertRaises(ValueError):save_labels(self.work,{'../elsewhere':self.label()})
        with self.assertRaises(ValueError):reference_for(self.work,'calm')
        self.assertEqual(style_references(self.work),{})
    def test_reference_cannot_escape_dataset(self):
        self.item['audio']='../../outside.wav'
        (dataset_root(self.work)/'manifest.jsonl').write_text(json.dumps(self.item)+'\n',encoding='utf-8')
        with self.assertRaises(ValueError):save_labels(self.work,{'a':self.label()})
        self.assertFalse((dataset_root(self.work)/'annotations.json').exists())
    def _write_wav(self, path, pcm_bytes):
        with wave.open(str(path), 'wb') as wf:
            wf.setnchannels(1); wf.setsampwidth(2); wf.setframerate(32000)
            wf.writeframes(pcm_bytes)
    def test_rebuild_migrates_annotations_for_unchanged_audio_only(self):
        root = dataset_root(self.work)
        same_pcm = b'\x01\x00' * 160
        diff_pcm = b'\x02\x00' * 160
        self._write_wav(root/'clips/dj_story_0001.wav', same_pcm)
        self._write_wav(root/'clips/dj_story_0002.wav', same_pcm + b'\x03\x00')
        old_records = [
            dict(id='dj_story_0001', audio='clips/dj_story_0001.wav', text='auto 1', style='unlabelled', speaker='unverified', approved=False, duration=5),
            dict(id='dj_story_0002', audio='clips/dj_story_0002.wav', text='auto 2', style='unlabelled', speaker='unverified', approved=False, duration=5),
        ]
        (root/'manifest.jsonl').write_text(''.join(json.dumps(r)+'\n' for r in old_records), encoding='utf-8')
        save_labels(self.work, {
            'dj_story_0001': {**self.label(), 'text': 'saved 1'},
            'dj_story_0002': {**self.label(), 'text': 'saved 2'},
        })
        new1 = root/'clips/dj_story_0003_deadbeef.wav'
        new2 = root/'clips/dj_story_0004_cafebabe.wav'
        self._write_wav(new1, same_pcm)
        self._write_wav(new2, diff_pcm)
        new_records = [
            dict(id='dj_story_0003_deadbeef', audio='clips/dj_story_0003_deadbeef.wav', audio_sha1=wav_pcm_digest(new1), text='auto 1', style='unlabelled', speaker='unverified', approved=False, duration=5),
            dict(id='dj_story_0004_cafebabe', audio='clips/dj_story_0004_cafebabe.wav', audio_sha1=wav_pcm_digest(new2), text='auto 2', style='unlabelled', speaker='unverified', approved=False, duration=5),
        ]
        (root/'manifest.jsonl').write_text(''.join(json.dumps(r)+'\n' for r in new_records), encoding='utf-8')
        self.assertEqual(migrate_annotations(root, old_records, new_records), 1)
        by_id = {r['id']: r for r in records(self.work)}
        self.assertTrue(by_id['dj_story_0003_deadbeef']['approved'])
        self.assertEqual(by_id['dj_story_0003_deadbeef']['text'], 'saved 1')
        self.assertFalse(by_id['dj_story_0004_cafebabe']['approved'])
        self.assertEqual(by_id['dj_story_0004_cafebabe']['text'], 'auto 2')

if __name__=='__main__':unittest.main()
