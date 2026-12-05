"""OCR only the measured visible rectangles of shortlisted form fields."""

import argparse
import json
import math
import tempfile
from collections import defaultdict
from pathlib import Path
from time import monotonic

import pymupdf

from prepare import scan_runtime


def read_region(page, job, output, temporary, executable, language, index):
    import cv2
    import numpy as np
    from scan_reader import OcrReadError, text_for, words_for

    box = pymupdf.Rect(job['boxPt'])
    if box.is_empty or not page.rect.contains(box):
        raise ValueError('OCR field lies outside its PDF page')
    dpi = min(360, math.floor(72 * math.sqrt(1_500_000 / box.get_area())),
              math.floor(72 * 3500 / max(box.width, box.height)))
    if dpi < 72:
        raise ValueError('OCR field exceeds the local raster budget')
    pix = page.get_pixmap(clip=box, dpi=dpi, colorspace=pymupdf.csRGB, alpha=False)
    crop = f'regional-{index}.png'
    pix.save(output / crop)
    rgb = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, 3)
    began = monotonic()
    groups = defaultdict(list)
    try:
        gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
        for word in words_for(gray, temporary / 'ocr.png', dpi, executable, language, 6, began + 20):
            groups[word['line']].append(word)
    except (OcrReadError, cv2.error):
        pass
    value = '\n'.join(text_for(words) for words in groups.values())
    return {**job, 'state': 'read' if value else 'unread', 'value': value, 'cropFile': crop,
            'ocrMs': (monotonic() - began) * 1000}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('directory', type=Path)
    directory = parser.parse_args().directory
    jobs = json.loads((directory / 'regional-plan.json').read_text(encoding='utf-8'))
    config, reason = scan_runtime()
    if not config:
        print(json.dumps([{**job, 'state': 'unavailable', 'reason': reason} for job in jobs]))
        return
    _, executable, language = config
    with pymupdf.open(directory / 'selected.pdf') as document, tempfile.TemporaryDirectory(dir=directory) as temporary:
        result = [read_region(document[job['filePage'] - 1], job, directory, Path(temporary), executable, language, index)
                  for index, job in enumerate(jobs, 1)]
    print(json.dumps(result, ensure_ascii=True))


if __name__ == '__main__':
    main()
