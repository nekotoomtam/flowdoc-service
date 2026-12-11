import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'runtime' / 'pdf-import'))
from scan_reader import hocr_line_metrics, observed_line
from spacing_v02 import measure_spacing, native_word_baseline


def word(key, box, source='pdf_native'):
    return {'id': key, 'sourceType': source, 'bboxPt': box}


def frame(x0, y0, x1, y1, source):
    return [{'bboxPt': box, 'sourceType': source, 'style': {'pattern': 'solid'}}
            for box in ([x0, y0, x1, y0], [x0, y1, x1, y1], [x0, y0, x0, y1],
                        [x1, y0, x1, y1], [75, y0, 75, y1])]


class SpacingEvidenceTest(unittest.TestCase):
    def test_native_baseline_uses_glyph_origins(self):
        glyphs = [{'matrix': (1,0,0,1,35,160)}, {'matrix': (0,1,-1,0,35,158)}]
        self.assertEqual(native_word_baseline(glyphs, 200), 40)
        self.assertIsNone(native_word_baseline(glyphs[1:], 200))

    def test_pdf_line_height_and_pitch_are_distinct_and_scoped_to_a_cell(self):
        page = {'pageSizePt': [160,200], 'text': [
            word('a', [30,36,60,47]), word('peer',[89,37,115,48]), word('b',[31,59,59,70]),
        ], 'lines': frame(20,25,130,130,'pdf_native'), 'images': []}
        spacing = measure_spacing(page, {'a':44,'peer':44.2,'b':67.5}, [0,0,160,200])
        lines = {tuple(line['textIds']): line for line in spacing['lineMetrics']}
        self.assertEqual(lines['a',]['lineHeightPt'], 11)
        self.assertEqual(lines['a',]['nextBaselineDistancePt'], 23.5)
        self.assertEqual(lines['a',]['nextTextIds'], ['b'])
        self.assertIsNone(lines['peer',]['nextBaselineDistancePt'])
        self.assertEqual(spacing['pageInsets']['rules']['insetsPt'],
                         {'left':20,'top':25,'right':30,'bottom':70})

    def test_ocr_estimates_insets_without_claiming_a_cropped_margin(self):
        page = {'pageSizePt': [160,200], 'text': [
            word('a',[30,40,60,47],'ocr'), word('b',[31,63,59,70],'ocr'),
        ], 'lines': frame(20,25,130,130,'opencv'), 'images': []}
        spacing = measure_spacing(page, {}, [0,10,160,200])
        first = spacing['lineMetrics'][0]
        self.assertEqual(first['baselineBasis'], 'ocr_box_bottom')
        self.assertEqual(first['nextBaselineDistancePt'], 23)
        self.assertEqual(spacing['cellInsets'][0]['insetsPt']['left'], 10)
        self.assertIsNone(spacing['pageInsets']['rules']['insetsPt']['top'])
        self.assertEqual(spacing['pageInsets']['rules']['basis'], 'estimated')

    def test_ocr_baseline_excludes_descenders_from_the_ink_box_bottom(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / 'test.hocr'
            path.write_text('<span class="ocr_line" title="bbox 50 100 90 120; baseline 0 -4; x_size 24"/>',
                            encoding='utf-8')
            metric, = hocr_line_metrics(path).values()
        scan_line = observed_line([{'box': (50,100,90,120), 'text': '1,400', 'confidence': 90,
                                    'lineMetrics': metric}], .25, .25)
        self.assertEqual(scan_line['baselinePointPt'], [17.5,29.0])
        self.assertEqual(scan_line['boxPt'][3], 30.0)
        self.assertEqual(scan_line['lineSizePt'], 6.0)


if __name__ == '__main__':
    unittest.main()
