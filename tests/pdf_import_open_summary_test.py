import copy
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'runtime' / 'pdf-import'))
from open_records_v02 import find_open_records


def fixture():
    guides = [100, 200, 350, 400]
    heading = {'headerBoxPt': [0, 100, 500, 120],
               'columnGuides': [{'xPt': x, 'observedStrokeId': f'g{i}'} for i, x in enumerate(guides)],
               'headings': [[], [], [], [], []]}
    lines = [{'id': f'g{i}', 'sourceType': 'pdf_native', 'bboxPt': [x, 100, x, 400],
              'style': {'pattern': 'solid'}} for i, x in enumerate(guides)]
    lines.append({'id': 'close', 'sourceType': 'pdf_native', 'bboxPt': [0, 400, 500, 400],
                  'style': {'pattern': 'solid'}})
    text = []
    for name, x0, y0, x1 in [
        ('r1', 10, 130, 30), ('r2', 110, 130, 130), ('r3', 210, 130, 230),
        ('r4', 360, 130, 380), ('r5', 420, 130, 440), ('r6', 210, 142, 232),
        ('s1', 222, 365, 254), ('s2', 257, 365, 282), ('s3', 285, 365, 328),
        ('s4', 244, 377, 274), ('s5', 277, 377, 306),
    ]:
        text.append({'id': name, 'sourceType': 'pdf_native', 'text': '任意文字', 'bboxPt': [x0, y0, x1, y0 + 10]})
    return {'text': text, 'lines': lines}, heading


class DetachedSummaryEvidenceTest(unittest.TestCase):
    def test_uses_geometry_and_preserves_record_membership(self):
        page, heading = fixture()
        evidence = find_open_records(page, heading)
        self.assertEqual([block['textIds'] for block in evidence['nonRecords']], [['s1', 's2', 's3', 's4', 's5']])
        self.assertEqual(evidence['reviewReasons'], [])
        self.assertEqual(evidence['unassigned'], [])
        cells = evidence['records'][0]['cells']
        self.assertEqual([item['textIds'] for item in cells[2]['lines']], [['r3'], ['r6']])
        self.assertEqual(len(evidence['records']), 1)

    def test_does_not_promote_ambiguous_detached_rows(self):
        for mode in ['missing-close', 'unpainted-guide', 'uncentered', 'separate-block', 'too-far-from-end']:
            with self.subTest(mode=mode):
                page, heading = fixture()
                if mode == 'missing-close':
                    page['lines'].pop()
                if mode == 'unpainted-guide':
                    heading['columnGuides'][1]['observedStrokeId'] = None
                for word in page['text']:
                    if not word['id'].startswith('s'):
                        continue
                    box = word['bboxPt']
                    if mode == 'uncentered':
                        box[0] -= 13
                        box[2] -= 13
                    if mode in ['separate-block', 'too-far-from-end'] and (mode == 'too-far-from-end' or box[1] == 365):
                        box[1] -= 48
                        box[3] -= 48
                evidence = find_open_records(page, heading)
                self.assertEqual(evidence['nonRecords'], [])
                self.assertIn('gap-after-body-without-a-confirmed-record-start', evidence['reviewReasons'])
                self.assertEqual({item for group in evidence['unassigned'] for item in group['textIds']},
                                 {'s1', 's2', 's3', 's4', 's5'})

    def test_translated_coordinates_and_other_text(self):
        page, heading = copy.deepcopy(fixture())
        for line in page['lines']:
            line['bboxPt'] = [value + (140 if i % 2 else 60) for i, value in enumerate(line['bboxPt'])]
        for word in page['text']:
            word['text'] = 'another label'
            word['bboxPt'] = [value + (140 if i % 2 else 60) for i, value in enumerate(word['bboxPt'])]
        heading['headerBoxPt'] = [value + (140 if i % 2 else 60) for i, value in enumerate(heading['headerBoxPt'])]
        for guide in heading['columnGuides']:
            guide['xPt'] += 60
        evidence = find_open_records(page, heading)
        self.assertEqual(len(evidence['nonRecords']), 1)
        self.assertEqual(evidence['reviewReasons'], [])


if __name__ == '__main__':
    unittest.main()
