import json
from pathlib import Path
import sys
import tempfile
import unittest
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from voice_dataset import dataset_root, records, save_labels, reference_for, style_references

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

if __name__=='__main__':unittest.main()
