"""Measure a form's embedded text and rules without rendering the sheet."""

import re

import pymupdf


COUNTER = re.compile(r'Page\s+(\d+)\s+of\s+(\d+)', re.I)


def observe_native_form(page, native, images):
    if native.rotation:
        return None
    flags = pymupdf.TEXTFLAGS_DICT & ~pymupdf.TEXT_PRESERVE_IMAGES
    lines = []
    for block in native.get_text('dict', flags=flags)['blocks']:
        for line in block.get('lines', []):
            for span in line['spans']:
                text = span['text'].strip()
                if text:
                    lines.append({'text': text, 'boxPt': [round(value, 3) for value in span['bbox']],
                                  'baselinePt': round(span['origin'][1], 3),
                                  'bold': bool(span['flags'] & pymupdf.TEXT_FONT_BOLD)})
    counters = [match for line in lines if (match := COUNTER.fullmatch(line['text']))]
    counter = None
    if len(counters) == 1:
        current, total = map(int, counters[0].groups())
        counter = {'current': current, 'total': total}
    horizontal, vertical = [], []
    for line in page.lines:
        left, top, right, bottom = (round(float(line[key]), 3) for key in ('x0', 'top', 'x1', 'bottom'))
        if abs(top-bottom) <= .2 and right-left > 1:
            horizontal.append([left, (top+bottom)/2, right])
        if abs(left-right) <= .2 and bottom-top > 1:
            vertical.append([(left+right)/2, top, bottom])
    return {'sizePt': [native.rect.width, native.rect.height], 'horizontal': horizontal, 'vertical': vertical,
            'lines': lines, 'images': images, 'pageCounter': counter}
