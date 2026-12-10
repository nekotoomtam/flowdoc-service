"""Infer physical text lines and conservative records within an open heading candidate."""
from bisect import bisect_right
from itertools import pairwise
from statistics import median


def center(box, axis):
    return (box[axis] + box[axis + 2]) / 2


def enclose(items):
    return [min(x[0] for x in items), min(x[1] for x in items),
            max(x[2] for x in items), max(x[3] for x in items)]


def grouped_rows(words):
    rows = []
    for word in sorted(words, key=lambda item: (center(item['bboxPt'], 1), item['bboxPt'][0])):
        height = word['bboxPt'][3] - word['bboxPt'][1]
        if not rows or center(word['bboxPt'], 1) - center(rows[-1][0]['bboxPt'], 1) > max(2, .2 * height):
            rows.append([])
        rows[-1].append(word)
    return [sorted(row, key=lambda item: item['bboxPt'][0]) for row in rows]


def row_center(row):
    return median(center(item['bboxPt'], 1) for item in row)


def text_chunks(row, scale):
    chunks = []
    for word in row:
        if not chunks or word['bboxPt'][0] - chunks[-1][-1]['bboxPt'][2] > max(4, .8 * scale):
            chunks.append([])
        chunks[-1].append(word)
    return chunks


def printed_bottom(page, heading, scale):
    left, header_top, right, start = heading['headerBoxPt']
    width = right - left
    observed = {g['observedStrokeId'] for g in heading['columnGuides'] if g['observedStrokeId']}
    dividers = [line['bboxPt'] for line in page['lines'] if line['id'] in observed]
    minimum = max(2, (len(heading['columnGuides']) + 1) // 2)
    for line in sorted(page['lines'], key=lambda item: item['bboxPt'][1]):
        x0, y, x1, end_y = line['bboxPt']
        if (line['sourceType'] != 'pdf_native' or line['style']['pattern'] != 'solid'
                or abs(y - end_y) > .5 or y - start < 3 * scale
                or max(abs(x0 - left), abs(x1 - right)) > width * .035):
            continue
        # Actual dividers ending at the stroke distinguish it from a later footer rule.
        supporting = sum(header_top - 2 <= top <= start + scale and abs(bottom - y) <= max(2, scale*.4)
                         for _, top, _, bottom in dividers)
        if supporting >= minimum:
            return line
    return None


def cells_for(row, guides, scale):
    cells = {}
    issue = None
    if any(a['bboxPt'][2] - b['bboxPt'][0] > max(.35, .12 * min(
               a['bboxPt'][2] - a['bboxPt'][0], b['bboxPt'][2] - b['bboxPt'][0]))
           for a, b in pairwise(row)):
        issue = 'overlapping-source-text'
    drifting = 0
    for chunk in text_chunks(row, scale):
        bbox = enclose([word['bboxPt'] for word in chunk])
        left, _, right, _ = bbox
        column = bisect_right([g['xPt'] for g in guides], left + .04)
        crossed = [index + 1 for index, g in enumerate(guides) if left + .4 < g['xPt'] < right - .4]
        drifting += bool(crossed)
        if any(guides[index - 1]['observedStrokeId'] for index in crossed):
            issue = issue or 'text-crosses-painted-divider'
        entry = cells.setdefault(column, {'bboxPt': bbox, 'textIds': [], 'overflowGuideIndexes': []})
        entry['bboxPt'] = enclose([entry['bboxPt'], bbox])
        entry['textIds'].extend(word['id'] for word in chunk)
        entry['overflowGuideIndexes'] = sorted(set(entry['overflowGuideIndexes'] + crossed))
    if drifting > 1:
        issue = issue or 'multiple-text-runs-cross-column-guides'
    return cells, issue


def aligned(seed, current, tolerance):
    if len(seed) < 3:
        return False
    matching = [key for key in seed.keys() & current.keys()
                if min(abs(seed[key]['bboxPt'][side] - current[key]['bboxPt'][side]) for side in (0, 2)) <= tolerance]
    return min(seed) in matching and len(matching) >= 3


def detached_non_record(groups, words, guides, start, record_bottom, closing_y, scale):
    """Recognize a compact, centered block in a proven lane at the bottom of the table."""
    if any(
        group['reason'] != 'gap-after-body-without-a-confirmed-record-start' for group in groups
    ):
        return None
    rows = [enclose([words[key]['bboxPt'] for key in group['textIds']]) for group in groups]
    left, top, right, bottom = enclose(rows)
    body_height = closing_y - start
    if (top - record_bottom < max(4 * scale, .08 * body_height)
            or bottom > closing_y
            or closing_y - top > max(4.5 * scale, .22 * body_height)
            or bottom - top > 3.5 * scale
            or any(center(second, 1) - center(first, 1) > 1.8 * scale for first, second in pairwise(rows))):
        return None
    lane = next(((a['xPt'], b['xPt']) for a, b in pairwise(guides)
                 if a['observedStrokeId'] and b['observedStrokeId'] and a['xPt'] <= left <= right <= b['xPt']), None)
    if lane is None:
        return None
    lane_left, lane_right = lane
    if (max(row[2] - row[0] for row in rows) < .45 * (lane_right - lane_left)
            or any(abs(center(row, 0) - (lane_left + lane_right) / 2) > .45 * scale for row in rows)):
        return None
    return {'textIds': [key for group in groups for key in group['textIds']]}


def find_open_records(page, heading):
    """Preserve editable source IDs with per-column text lines and explicit uncertainty."""
    left, _, right, start = heading['headerBoxPt']
    guides = heading['columnGuides']
    native = [item for item in page['text'] if item['sourceType'] == 'pdf_native'
              and start + .5 < center(item['bboxPt'], 1) and left - 1 <= center(item['bboxPt'], 0) <= right + 1]
    leading = [item['bboxPt'][3] - item['bboxPt'][1] for item in native
               if center(item['bboxPt'], 1) < start + 48]
    if not leading:
        return None
    scale = median(leading)
    if scale <= 0:
        return None
    close = printed_bottom(page, heading, scale)
    body = grouped_rows(item for item in native if not close or center(item['bboxPt'], 1) < close['bboxPt'][1])
    records, unassigned = [], []
    prior_y = start
    seed = None
    boundary = None
    for row in body:
        y = row_center(row)
        current, issue = cells_for(row, guides, scale)
        peer_start = seed is not None and aligned(seed, current, max(3, .65 * scale))
        if boundary or issue or (y - prior_y > ((5.0 if len(records) == 1 and not close and prior_y - start <= 2 * scale else 3.0) * scale)
                                 and (not peer_start or y - prior_y > 5 * scale)):
            boundary = boundary or issue or 'gap-after-body-without-a-confirmed-record-start'
            unassigned.append({'reason': issue or boundary,'textIds': [item['id'] for item in row]})
            continue
        if not records or peer_start:
            records.append([[] for _ in heading['headings']])
            seed = current if len(current) >= 3 else None
        elif seed is None and len(current) >= 3:
            seed = current
        for col, line in current.items():
            records[-1][col].append(line)
        prior_y = y
    if not records:
        return None
    spans = []
    for index, record in enumerate(records, 1):
        rect = enclose([line['bboxPt'] for stack in record for line in stack])
        spans.append({'id': f'open-record-{index}','bboxPt': rect,
                      'cells': [{'columnIndex': col, 'status': 'candidate' if lines else 'unoccupied', 'lines': lines}
                                for col, lines in enumerate(record, 1)]})
    summary = None
    if close and seed and unassigned:
        words_by_id = {item['id']: item for item in native}
        record_bottom = max(record['bboxPt'][3] for record in spans)
        summary = detached_non_record(unassigned, words_by_id, guides, start, record_bottom, close['bboxPt'][1], scale)
    if summary:
        unassigned = []
    review = set(item['reason'] for item in unassigned)
    if close is None:
        review.add('no-confirmed-painted-lower-boundary')
    if seed is None:
        review.add('sparse-record-boundaries')
    return {'records': spans,
            'bodyBoxPt': [left, start, right, close['bboxPt'][1] if close else max(r['bboxPt'][3] for r in spans)],
            'closingStrokeId': close['id'] if close else None,
            'nonRecords': [summary] if summary else [],
            'unassigned': unassigned, 'reviewReasons': sorted(review)}
