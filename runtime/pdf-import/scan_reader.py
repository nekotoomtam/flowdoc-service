"""Extract measured evidence from one image-only page using local OCR."""

import csv
import io
import math
import os
import re
import subprocess
import tempfile
from collections import defaultdict
from itertools import islice
from pathlib import Path
from time import monotonic
from xml.etree import ElementTree

import cv2
import numpy as np
import pymupdf
from scan_graphics import capture_graphics


MAX_DPI = 240
MAX_PIXELS = 12_000_000
MAX_DIMENSION = 5000
PAGE_TIMEOUT_SECONDS = 45
OCR_TIMEOUT_SECONDS = 25
MAX_CELL_READS = 12
MAX_RULES = 300
MAX_TOKEN_RECHECKS = 6
LOW_WORD_CONFIDENCE = 20
CELL_TOLERANCE_PT = 2.5
COUNTER_LINE = re.compile(r"\s*\|?\s*page\s*([0-9lI|!]{1,5})\s*of\s*([0-9lI|!]{1,5})\s*\|?\s*", re.I)
NUMBER = re.compile(r"[0-9]{1,5}")
DIGITS = '0123456789'
CONTAINER_CANDIDATE = re.compile(r'[A-Z]{3}[UJZ][A-Z0-9]{7}')
CONTAINER_NUMBER = re.compile(r'[A-Z]{3}[UJZ][0-9]{7}')
THAI_WORD = re.compile(r'[\u0e00-\u0e7f]+')
ABBREVIATION_REPEAT = re.compile(r'([A-Z]{1,4})([a-z])([A-Z]{1,4})(\.,?)')


class OcrReadError(ValueError):
    pass


def rasterize(page, dpi_limit=MAX_DPI):
    width, height = page.rect.width, page.rect.height
    dimension_bound = int(72 * (MAX_DIMENSION - 1) / max(width, height))
    area_bound = int(72 * math.sqrt((MAX_PIXELS - 2 * MAX_DIMENSION) / (width * height)))
    dpi = min(dpi_limit, dimension_bound, area_bound)
    if dpi < 1:
        raise ValueError("Scanned PDF page is too large to rasterize")
    pixmap = page.get_pixmap(dpi=dpi, colorspace=pymupdf.csGRAY, alpha=False)
    return np.frombuffer(pixmap.samples, dtype=np.uint8).reshape(pixmap.height, pixmap.width), dpi


def estimate_deskew(gray):
    width = gray.shape[1]
    edges = cv2.Canny(gray, 55, 150)
    segments = cv2.HoughLinesP(edges, 1, np.pi / 720, 90,
                               minLineLength=width * .30, maxLineGap=width * .035)
    directions = []
    if segments is not None:
        for x0, y0, x1, y1 in segments[:, 0].tolist():
            if x0 == x1:
                continue
            angle = math.degrees(math.atan((y1 - y0) / (x1 - x0)))
            if abs(angle) <= 5:
                directions.append((angle, math.hypot(x1 - x0, y1 - y0)))
    if len(directions) < 3:
        return 0.0
    remaining = sum(weight for _, weight in directions) / 2
    for angle, weight in sorted(directions):
        remaining -= weight
        if remaining <= 0:
            return angle if abs(angle) >= .12 else 0.0
    return 0.0


def detect_rules(gray, sx, sy):
    height, width = gray.shape
    _, ink = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV | cv2.THRESH_OTSU)
    results = []
    for horizontal, kernel in ((True, (max(9, round(width * .065)), 1)),
                               (False, (1, max(9, round(height * .02))))):
        mask = cv2.morphologyEx(ink, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, kernel))
        contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        rules = []
        for contour in contours:
            x, y, width_px, height_px = cv2.boundingRect(contour)
            length, thickness = (width_px, height_px) if horizontal else (height_px, width_px)
            if length >= max(kernel) and length >= 8 * thickness:
                line = (x * sx, (y + height_px / 2) * sy, (x + width_px) * sx, height_px * sy) if horizontal else (
                    (x + width_px / 2) * sx, y * sy, (y + height_px) * sy, width_px * sx)
                rules.append((length, line))
        results.append(sorted((item[1] for item in sorted(rules, reverse=True)[:MAX_RULES]),
                              key=lambda line: (line[1], line[0])))
    return results


def merge_candidates(horizontal, vertical):
    cells = set()
    tol = CELL_TOLERANCE_PT
    for wall_x, wall_top, wall_bottom, _ in vertical:
        spanning = [line for line in horizontal if wall_top - tol <= line[1] <= wall_bottom + tol]
        for opens_right in (True, False):
            if opens_right:
                brackets = [line for line in spanning if line[0] <= wall_x + tol and line[2] >= wall_x + 24]
                stops = [line[1] for line in spanning if line[0] < wall_x - 10 and abs(line[2] - wall_x) <= tol]
            else:
                brackets = [line for line in spanning if line[0] <= wall_x - 24 and line[2] >= wall_x - tol]
                stops = [line[1] for line in spanning if line[2] > wall_x + 10 and abs(line[0] - wall_x) <= tol]
            for top, bottom in zip(brackets, brackets[1:]):
                y0, y1 = top[1], bottom[1]
                internal = []
                for y in stops:
                    if y0 + tol < y < y1 - tol and (not internal or y - internal[-1] > tol):
                        internal.append(y)
                if not internal:
                    continue
                if opens_right:
                    edge = min(top[2], bottom[2])
                    walls = [x for x, start, end, _ in vertical if wall_x + 24 <= x <= edge + tol
                             and start <= y0 + tol and end >= y1 - tol]
                    cells.add(((wall_x, y0, min(walls) if walls else edge, y1), len(internal) + 1, not walls))
                else:
                    edge = max(top[0], bottom[0])
                    walls = [x for x, start, end, _ in vertical if edge - tol <= x <= wall_x - 24
                             and start <= y0 + tol and end >= y1 - tol]
                    if walls:
                        cells.add(((max(walls), y0, wall_x, y1), len(internal) + 1, False))
    return sorted(cells, key=lambda cell: (cell[0][1], cell[0][0], cell[0][3], cell[0][2]))


def hocr_line_metrics(path):
    """Index Tesseract's line baselines by the line boxes shared with TSV."""
    try:
        markup = ElementTree.parse(path)
    except (OSError, ElementTree.ParseError):
        return {}
    lines = {}
    for node in markup.iter():
        if node.get('class') != 'ocr_line':
            continue
        fields = dict(field.strip().split(maxsplit=1) for field in node.get('title', '').split(';') if ' ' in field.strip())
        try:
            left, top, right, bottom = map(int, fields['bbox'].split())
            slope, intercept = map(float, fields['baseline'].split())
            size = float(fields['x_size'])
        except (ValueError, KeyError):
            continue
        if all(map(math.isfinite, (slope, intercept, size))) and size > 0 and right > left and bottom > top:
            lines[left, top, right, bottom] = (left, bottom + intercept, slope, size)
    return lines


def words_for(gray, path, dpi, executable, language, psm, deadline, whitelist=None, *, metrics=False):
    valid, encoded = cv2.imencode('.png', gray, [cv2.IMWRITE_PNG_COMPRESSION, 3])
    if not valid:
        raise OcrReadError("Could not encode page for local OCR")
    path.write_bytes(encoded.tobytes())
    remaining = deadline - monotonic()
    if remaining <= 0:
        raise OcrReadError("Local OCR exceeded its per-page deadline")
    options = ['-c', f'tessedit_char_whitelist={whitelist}'] if whitelist else []
    output = path.with_suffix('') if metrics else 'stdout'
    if metrics:
        # TSV and hOCR share the same recognition pass and the same line boxes.
        options += ['-c', 'tessedit_create_hocr=1']
    try:
        result = subprocess.run([str(executable), str(path), str(output), '--dpi', str(dpi), '-l', language,
                                 '--psm', str(psm), '-c', 'tessedit_create_tsv=1', *options],
                                capture_output=True, encoding='utf-8', check=True,
                                env={**os.environ, 'OMP_THREAD_LIMIT': '1'},
                                timeout=min(remaining, OCR_TIMEOUT_SECONDS))
    except subprocess.TimeoutExpired:
        raise OcrReadError("Local OCR exceeded its per-page deadline") from None
    except (OSError, subprocess.CalledProcessError):
        raise OcrReadError("Tesseract could not run local OCR with the requested language") from None
    tsv = output.with_suffix('.tsv').read_text(encoding='utf-8') if metrics else result.stdout
    line_metrics = hocr_line_metrics(output.with_suffix('.hocr')) if metrics else {}
    rows = csv.DictReader(io.StringIO(tsv), delimiter='\t', quoting=csv.QUOTE_NONE)
    if not rows.fieldnames or 'conf' not in rows.fieldnames or 'text' not in rows.fieldnames:
        raise OcrReadError("Tesseract did not return word positions")
    words = []
    by_line = {}
    for row in rows:
        if row.get('level') not in ('4', '5'):
            continue
        line = (row['block_num'], row['par_num'], row['line_num'])
        x, y, width, height = (int(row[key]) for key in ('left', 'top', 'width', 'height'))
        if row['level'] == '4' and metrics:
            by_line[line] = line_metrics.get((x, y, x + width, y + height))
        if row['level'] == '5' and row.get('text', '').strip() and width > 0 and height > 0:
            words.append({'text': row['text'].strip(), 'box': (x, y, x + width, y + height),
                          'line': line, 'confidence': float(row['conf']),
                          **({'lineMetrics': by_line[line]} if by_line.get(line) else {})})
    return words


def text_for(words):
    if not words:
        return ''
    text = [words[0]['text']]
    for previous, current in zip(words, words[1:]):
        x0, y0, _, y1 = current['box']
        _, previous_top, previous_right, previous_bottom = previous['box']
        # Tesseract TSV often separates Thai words even without a printed space.
        close_thai = (THAI_WORD.fullmatch(previous['text']) and THAI_WORD.fullmatch(current['text'])
                      and x0 - previous_right <= .45 * max(y1 - y0, previous_bottom - previous_top))
        text.extend(('' if close_thai else ' ', current['text']))
    return ''.join(text)


def valid_container(text):
    if not CONTAINER_NUMBER.fullmatch(text):
        return False
    # ISO 6346 assigns letters 10–38, skipping multiples of 11.
    letters = (ord(letter) - ord('A') for letter in text[:4])
    values = [10 + index + (index + 9) // 10 for index in letters] + list(map(int, text[4:-1]))
    check = sum(value * (2 ** index) for index, value in enumerate(values)) % 11 % 10
    return check == int(text[-1])


def reread_token(gray, word, whitelist, read):
    x0, y0, x1, y1 = word['box']
    height, width = gray.shape
    crop = gray[max(0, y0 - 2):min(height, y1 + 2), max(0, x0 - 2):min(width, x1 + 2)]
    if not crop.size or crop.size > 40_000:
        return None
    reads = []
    for zoom in (2, 4):
        image = cv2.resize(crop, None, fx=zoom, fy=zoom, interpolation=cv2.INTER_CUBIC)
        _, image = cv2.threshold(image, 0, 255, cv2.THRESH_BINARY | cv2.THRESH_OTSU)
        image = cv2.copyMakeBorder(image, 16, 16, 16, 16, cv2.BORDER_CONSTANT, value=255)
        words = read(image, 7, whitelist=whitelist, language_override='eng')
        if len(words) != 1:
            return None
        reads.append(words[0])
    first, second = reads
    if first['text'] != second['text']:
        return None
    return first['text'], min(first['confidence'], second['confidence']), max(first['confidence'], second['confidence'])


def refinement_candidates(lines):
    for line in lines:
        if len(line) == 1:
            word = line[0]
            text = word['text']
            if word['confidence'] < 80 and NUMBER.fullmatch(text):
                yield line, 0, 'number', DIGITS, None
            elif (CONTAINER_CANDIDATE.fullmatch(text) and sum(char in DIGITS for char in text[4:]) >= 5
                  and not valid_container(text)):
                yield line, 0, 'container', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' + DIGITS, None
            continue
        if sum(word['text'].isascii() and word['text'].isupper() for word in line) < 2:
            continue
        for index, word in enumerate(line):
            match = ABBREVIATION_REPEAT.fullmatch(word['text'])
            if word['confidence'] < 50 and match:
                before, repeated, after, punctuation = match.groups()
                if repeated.upper() in (before[-1], after[0]):
                    yield line, index, 'abbreviation', None, before + after + punctuation


def refine_tokens(gray, lines, read):
    for line, index, kind, whitelist, expected in islice(refinement_candidates(lines), MAX_TOKEN_RECHECKS):
        word = line[index]
        original = word['text']
        try:
            result = reread_token(gray, word, whitelist, read)
        except OcrReadError:
            break
        if result is None:
            continue
        text, lowest, highest = result
        if text == original:
            continue
        if kind == 'number':
            accept = NUMBER.fullmatch(text) and lowest >= 80 and lowest >= word['confidence'] + 10
        elif kind == 'container':
            accept = (valid_container(text) and text[:4] == original[:4] and highest >= 50
                      and sum(left != right for left, right in zip(text, original)) == 1)
        else:
            accept = text == expected and lowest >= 80
        if accept:
            line[index] = {**word, 'text': text, 'confidence': lowest, 'originalText': original}


def bounds(words):
    boxes = [word['box'] for word in words]
    return min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes)


def scale_box(box, sx, sy):
    return box[0] * sx, box[1] * sy, box[2] * sx, box[3] * sy


def rounded(values):
    return [round(value, 2) for value in values]


def observed_line(line, sx, sy):
    observed = {'text': text_for(line), 'boxPt': rounded(scale_box(bounds(line), sx, sy)),
                'confidence': round(sum(word['confidence'] for word in line) / len(line), 2)}
    metrics = next((word['lineMetrics'] for word in line if 'lineMetrics' in word), None)
    if metrics:
        x, y, slope, size = metrics
        left, _, right, _ = bounds(line)
        middle = (left + right) / 2
        observed['baselinePointPt'] = [middle * sx, (y + slope * (middle - x)) * sy]
        observed['lineSizePt'] = size * sy
    if any('originalText' in word for word in line):
        observed['originalText'] = text_for([{**word, 'text': word.get('originalText', word['text'])} for word in line])
    uncertain = [{'text': word['text'], 'boxPt': rounded(scale_box(word['box'], sx, sy)),
                  'confidence': round(word['confidence'], 2)}
                 for word in line if word['confidence'] < LOW_WORD_CONFIDENCE]
    if uncertain:
        observed['lowConfidenceWords'] = uncertain
    return observed


def capture_numbers(pair):
    if pair and all(NUMBER.fullmatch(value) for value in pair):
        current, total = map(int, pair)
        if 0 < current <= total:
            return current, total
    return None


def match_counter(line):
    match = COUNTER_LINE.fullmatch(text_for(line))
    return match.groups() if match else None


def cell_for(topic, cells):
    x0, y0, x1, y1 = topic
    matching = [cell for cell in cells if cell[0][0] <= x0 < x1 <= cell[0][2]
                and cell[0][1] <= y0 < y1 <= cell[0][3]]
    return matching[0] if len(matching) == 1 else None


def inset(cell, sx, sy):
    margin = 1.1
    x0, y0, x1, y1 = cell
    return math.ceil((x0 + margin) / sx), math.ceil((y0 + margin) / sy), math.floor((x1 - margin) / sx), math.floor((y1 - margin) / sy)


def numeric_recheck(gray, line, read, known):
    if len(line) != 4 or line[0]['text'].lower() != 'page' or line[2]['text'].lower() != 'of':
        return None
    digits = []
    for word, value in zip((line[1], line[3]), known):
        if NUMBER.fullmatch(value):
            digits.append(value)
            continue
        x0, y0, x1, y1 = word['box']
        crop = gray[y0:y1, x0:x1]
        if not crop.size:
            return None
        if crop.shape[0] < 40:
            crop = cv2.resize(crop, None, fx=2, fy=2, interpolation=cv2.INTER_CUBIC)
        crop = cv2.copyMakeBorder(crop, 20, 20, 24, 24, cv2.BORDER_CONSTANT, value=255)
        digits.append(''.join(word['text'] for word in read(crop, 13, whitelist=DIGITS)))
    return capture_numbers(digits)


def counter_for_line(gray, line, cells, sx, sy, read):
    pixels = bounds(line)
    box = scale_box(pixels, sx, sy)
    cell = cell_for(box, cells)
    pair = match_counter(line)
    initial = capture_numbers(pair)
    if initial is not None:
        return initial, box, cell
    x0, y0, x1, y1 = pixels
    pad = y1 - y0
    left, top, right, bottom = inset(cell[0], sx, sy) if cell else (0, 0, gray.shape[1], gray.shape[0])
    crop = gray[max(top, y0 - round(pad * .25)):min(bottom, y1 + round(pad * .25)),
                max(left, x0 - round(pad * .17)):min(right, x1 + round(pad * .38))]
    reread = match_counter(read(crop, 13)) if crop.size else None
    if reread:
        for first, second in zip(pair, reread):
            if NUMBER.fullmatch(first) and NUMBER.fullmatch(second) and int(first) != int(second):
                return None
        pair = tuple(first if NUMBER.fullmatch(first) else second for first, second in zip(pair, reread))
    target = capture_numbers(pair) or numeric_recheck(gray, line, read, pair)
    return (target, box, cell) if target is not None else None


def counter_for_cell(gray, cell, sx, sy, read):
    x0, y0, x1, y1 = inset(cell[0], sx, sy)
    crop = gray[y0:y1, x0:x1]
    if not crop.size:
        return None
    zoom = 2 if crop.size < 300_000 else 1
    if zoom == 2:
        crop = cv2.resize(crop, None, fx=zoom, fy=zoom, interpolation=cv2.INTER_CUBIC)
    crop = cv2.copyMakeBorder(crop, 16, 16, 16, 16, cv2.BORDER_CONSTANT, value=255)
    line = read(crop, 6)
    pair = match_counter(line)
    if not pair:
        return None
    digits = capture_numbers(pair) or numeric_recheck(crop, line, read, pair)
    if not digits:
        return None
    a, b, c, d = bounds(line)
    box = scale_box((x0 + (a - 16) / zoom, y0 + (b - 16) / zoom,
                     x0 + (c - 16) / zoom, y0 + (d - 16) / zoom), sx, sy)
    return digits, box, cell


def find_counter(gray, lines, horizontal, vertical, sx, sy, read):
    cells = merge_candidates(horizontal, vertical)
    candidates = [line for line in lines if match_counter(line)]
    if len(candidates) > 1:
        return None
    selected = counter_for_line(gray, candidates[0], cells, sx, sy, read) if candidates else None
    if selected is None and len(cells) <= MAX_CELL_READS:
        results = []
        for cell in cells:
            found = counter_for_cell(gray, cell, sx, sy, read)
            if found is not None:
                results.append(found)
            if len(results) > 1:
                break
        selected = results[0] if len(results) == 1 else None
    if selected is None:
        return None
    (current, total), box, cell = selected
    return {'text': f'Page {current} of {total}', 'current': current, 'total': total,
            'boxPt': rounded(box), 'cellPt': rounded(cell[0]) if cell else None,
            'rowSpan': cell[1] if cell else None, 'rightEdgeInferred': cell[2] if cell else False}


def read_scan(page, original_page, scratch, tesseract, language='eng', *, evidence_assets=None, form_assets=None):
    """Read one page; return PDF points on the deskewed input-sized canvas."""
    deadline = monotonic() + PAGE_TIMEOUT_SECONDS
    cv2.setNumThreads(1)
    gray, dpi = rasterize(page)
    height, width = gray.shape
    sx, sy = page.rect.width / width, page.rect.height / height
    angle = estimate_deskew(gray)
    affine = None
    if angle:
        affine = cv2.getRotationMatrix2D((width / 2, height / 2), angle, 1)
        gray = cv2.warpAffine(gray, affine, (width, height), flags=cv2.INTER_LINEAR, borderValue=255)
    horizontal, vertical = detect_rules(gray, sx, sy)
    with tempfile.TemporaryDirectory(prefix='scan-', dir=Path(scratch)) as folder:
        path = Path(folder) / 'ocr.png'

        def read(image, mode, whitelist=None, language_override=None, *, metrics=False):
            return words_for(image, path, dpi, tesseract, language_override or language, mode, deadline,
                             whitelist, metrics=metrics)

        grouped = defaultdict(list)
        for word in read(gray, 11, metrics=evidence_assets is not None):
            grouped[word['line']].append(word)
        lines = list(grouped.values())
        counter = find_counter(gray, lines, horizontal, vertical, sx, sy, read)
        refine_tokens(gray, lines, read)
    result = {'originalPage': original_page, 'sizePt': rounded((page.rect.width, page.rect.height)),
            'deskewDegrees': round(angle, 3), 'horizontal': [rounded(line) for line in horizontal],
            'vertical': [rounded(line) for line in vertical],
            'lines': [observed_line(line, sx, sy) for line in lines],
            'pageCounter': counter}

    if evidence_assets is not None:
        from scan_details import color_details, dashed_rules

        detail, detail_dpi = rasterize(page, dpi_limit=300)
        if detail_dpi == dpi:
            result['dashed'] = dashed_rules(gray, sx, sy)
        else:
            detail_height, detail_width = detail.shape
            if angle:
                detail_affine = cv2.getRotationMatrix2D((detail_width / 2, detail_height / 2), angle, 1)
                detail = cv2.warpAffine(detail, detail_affine, (detail_width, detail_height), borderValue=255)
            result['dashed'] = dashed_rules(detail, page.rect.width / detail_width, page.rect.height / detail_height)
        del detail
        result['graphics'], result['textInk'] = color_details(page, dpi, affine, sx, sy, evidence_assets, result['lines'])
        # Convert the exact inverse OpenCV matrix from pixels to PDF points.
        inverse = cv2.invertAffineTransform(affine) if affine is not None else np.eye(2, 3)
        (a, b, c), (d, e, f) = inverse.tolist()
        result['deskewedToRenderedPt'] = [a, b * sx / sy, c * sx, d * sy / sx, e, f * sy]
    if form_assets is not None:
        try:
            result["formGraphics"] = capture_graphics(page, dpi, affine, (width, height),
                                                     lines, sx, sy, form_assets)
        except (cv2.error, pymupdf.FileDataError):
            result["formGraphics"] = []
    return result
