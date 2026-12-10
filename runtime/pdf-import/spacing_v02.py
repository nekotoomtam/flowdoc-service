"""Measure text and whitespace on the normalized PDF-point canvas."""

from collections import defaultdict
from statistics import median

from native_table_v02 import closed_regions, rows_by_position, spaced_groups
from open_records_v02 import enclose


def native_word_baseline(chars, page_bottom):
    # pdfminer reports an origin in bottom-up coordinates even though word boxes
    # are top-down. A horizontal baseline has a single page Y.
    values = []
    for char in chars:
        matrix = char.get('matrix')
        if matrix:
            a, b, c, d, _, y = matrix
            if a > 0 and d > 0 and abs(b) < .001 and abs(c) < .001:
                values.append(page_bottom - y)
    return median(values) if values else None


def insets(outer, inner, obscured=(False, False, False, False)):
    deltas = (inner[0] - outer[0], inner[1] - outer[1],
              outer[2] - inner[2], outer[3] - inner[3])
    return {side: None if hidden or delta < -.5 else round(max(0, delta), 3)
            for side, delta, hidden in zip(('left', 'top', 'right', 'bottom'), deltas, obscured)}


def enclosed(outer, inner, tolerance=.5):
    return (outer[0] - tolerance <= inner[0] <= inner[2] <= outer[2] + tolerance
            and outer[1] - tolerance <= inner[1] <= inner[3] <= outer[3] + tolerance)


def axis_aligned_box(rule):
    left, top, right, bottom = rule['bboxPt']
    width, height = right - left, bottom - top
    if width >= 6 and height <= max(.6, .04 * width):
        return [left, (top + bottom) / 2, right, (top + bottom) / 2]
    if height >= 6 and width <= max(.6, .04 * height):
        return [(left + right) / 2, top, (left + right) / 2, bottom]
    return None


def cell_scopes(page):
    native_regions = page.get('regions', ())
    scopes = [(tuple(region['bboxPt']), 'pdf_native') for region in native_regions
              if len(region['polygonRingsPt']) == 1 and len(region['polygonRingsPt'][0]) == 5]
    for source in ('pdf_native', 'opencv'):
        if source == 'pdf_native' and native_regions:
            continue
        strokes = [{'bboxPt': box, 'style': rule['style']} for rule in page['lines']
                   if rule['sourceType'] == source and (box := axis_aligned_box(rule)) is not None]
        for polygon in closed_regions(strokes) or ():
            left, top, right, bottom = polygon.bounds
            area = (right - left) * (bottom - top)
            if right - left >= 6 and bottom - top >= 4 and polygon.area >= .99 * area:
                scopes.append((polygon.bounds, source))
    return sorted(scopes, key=lambda scope: (scope[0][2]-scope[0][0]) * (scope[0][3]-scope[0][1]))


def page_inset_measure(items, canvas, visible_box):
    if not items:
        return None
    bbox = enclose([item['bboxPt'] for item in items])
    visible = insets(canvas, visible_box)
    touches = insets(visible_box, bbox)
    obscured = [crop is None or crop > .5 or gap is None or gap <= .5
                for crop, gap in zip(visible.values(), touches.values())]
    estimate = any(item['sourceType'] != 'pdf_native' for item in items)
    return {'boundsPt': bbox, 'insetsPt': insets(canvas, bbox, obscured),
            'basis': 'estimated' if estimate else 'derived'}


def aligned(a, b):
    left_a, _, right_a, _ = a['bboxPt']
    left_b, _, right_b, _ = b['bboxPt']
    overlap = min(right_a, right_b) - max(left_a, left_b)
    return (overlap >= .5 * min(right_a - left_a, right_b - left_b)
            and min(abs(left_a - left_b), abs(right_a - right_b)) <= 8)


def line_metrics(items, baselines, ocr_sizes):
    bbox = enclose([item['bboxPt'] for item in items])
    text_ids = [item['id'] for item in items]
    source = items[0]['sourceType']
    origins = [baselines[key] for key in text_ids if key in baselines]
    if origins:
        baseline, basis = median(origins), 'pdf_glyph_origin' if source == 'pdf_native' else 'ocr_baseline'
    else:
        baseline, basis = bbox[3], 'pdf_box_bottom' if source == 'pdf_native' else 'ocr_box_bottom'
    ocr_size = ocr_sizes.get(text_ids[0])
    height_basis = 'pdf_text_box' if source == 'pdf_native' else 'ocr_line_size' if ocr_size else 'ocr_ink_box'
    return {'textIds': text_ids, 'sourceType': source, 'bboxPt': bbox,
            'lineHeightPt': round(ocr_size or bbox[3] - bbox[1], 3),
            'lineHeightBasis': height_basis,
            'baselinePt': round(baseline, 3), 'baselineBasis': basis,
            'nextTextIds': None, 'nextBaselineDistancePt': None, 'nextBaselineDistanceBasis': None}


def measure_spacing(page, baselines, visible_box, ocr_sizes=None):
    width, height = page['pageSizePt']
    canvas = [0, 0, width, height]
    rules = page['lines']
    scopes = cell_scopes(page)
    ocr_sizes = ocr_sizes or {}
    items = [item for item in page['text'] if item['bboxPt'][2] > item['bboxPt'][0]
             and item['bboxPt'][3] > item['bboxPt'][1]]
    words = {item['id']: item for item in items}
    # Explicit native table membership takes priority over geometric grouping.
    grouped_table = {}
    for table in page.get('editableTables', ()):
        for record in table['records']:
            for cell in record['cells']:
                ids = [tuple(key for key in line if key in words) for line in cell['lineTextIds']]
                owner = (table['id'], record['id'], cell['columnId'])
                grouped_table.update((key, (owner, line)) for line in ids for key in line)
    buckets = defaultdict(list)
    table_lines = {}
    cell_text = defaultdict(list)
    for item in items:
        box, source = item['bboxPt'], item['sourceType']
        scope = next(((frame, rule_source) for frame, rule_source in scopes if enclosed(frame, box)
                      and (source == 'pdf_native') == (rule_source == 'pdf_native')), None)
        if scope:
            cell_text[scope].append(item)
        membership = grouped_table.get(item['id'])
        if membership:
            owner, line = membership
            table_lines.setdefault((owner, line), []).append(item)
        else:
            buckets[scope, source].append(item)

    sequences = defaultdict(list)
    for (owner, _), members in table_lines.items():
        sequences[owner].append(line_metrics(sorted(members, key=lambda item: item['bboxPt'][0]), baselines, ocr_sizes))
    for key, members in buckets.items():
        if key[1] == 'ocr':
            groups = [[item] for item in members]
        else:
            groups = [piece for row in rows_by_position(members) for piece in spaced_groups(
                row, max(6, 1.25 * median(item['bboxPt'][3] - item['bboxPt'][1] for item in row)))]
        sequences[key] = [line_metrics(group, baselines, ocr_sizes) for group in groups]

    lines = []
    for sequence in sequences.values():
        sequence.sort(key=lambda item: (item['baselinePt'], item['bboxPt'][0]))
        for index, current in enumerate(sequence):
            for next_index in range(index + 1, len(sequence)):
                following = sequence[next_index]
                pitch = following['baselinePt'] - current['baselinePt']
                if pitch > max(30, 3 * current['lineHeightPt']):
                    break
                if pitch > .55 * min(current['lineHeightPt'], following['lineHeightPt']) and aligned(current, following):
                    current['nextTextIds'] = following['textIds']
                    current['nextBaselineDistancePt'] = round(pitch, 3)
                    current['nextBaselineDistanceBasis'] = 'derived' if (
                        current['baselineBasis'] == following['baselineBasis'] == 'pdf_glyph_origin') else 'estimated'
                    break
        lines.extend(sequence)

    cell_insets = []
    for (box, source), members in cell_text.items():
        content = enclose([item['bboxPt'] for item in members])
        cell_insets.append({'boundsPt': list(box), 'textIds': [item['id'] for item in members],
                            'insetsPt': insets(box, content), 'sourceType': source,
                            'basis': 'derived' if source == 'pdf_native' else 'estimated'})
    foreground = [image for image in page.get('images', ()) if image.get('layer') != 'background'
                  and (image['bboxPt'][2]-image['bboxPt'][0]) * (image['bboxPt'][3]-image['bboxPt'][1]) < .8*width*height]
    # Keep small printed rules if connected into a cell. Detached short strokes
    # (a common OCR artefact in titles) do not establish the form-frame bounds.
    structural_rules = [rule for rule in rules if rule['style']['pattern'] == 'solid'
                        and (rule['bboxPt'][2]-rule['bboxPt'][0] >= .35*width
                             or any(enclosed(box, rule['bboxPt']) for box, _ in scopes))]
    return {'lineMetrics': sorted(lines, key=lambda item: (item['bboxPt'][1], item['bboxPt'][0])),
            'pageInsets': {'content': page_inset_measure(items + rules + foreground, canvas, visible_box),
                           'rules': page_inset_measure(structural_rules, canvas, visible_box)},
            'cellInsets': cell_insets}
