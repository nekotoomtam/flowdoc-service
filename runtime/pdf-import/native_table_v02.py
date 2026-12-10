"""Recover closed vector regions and propose borderless columns from local text geometry."""

from bisect import bisect_right
from statistics import median

from shapely.geometry import LineString, Point, mapping
from shapely.ops import polygonize, unary_union


MAX_EDGES = 600
JOIN_TOLERANCE_PT = 1.25


def closed_regions(lines):
    # Repairs in the topology graph must never change the original painted strokes.
    horizontal = [l['bboxPt'] for l in lines if l['style']['pattern'] == 'solid' and l['bboxPt'][1] == l['bboxPt'][3]]
    vertical = [l['bboxPt'] for l in lines if l['style']['pattern'] == 'solid' and l['bboxPt'][0] == l['bboxPt'][2]]
    if len(horizontal) + len(vertical) > MAX_EDGES:
        return None
    paths = []
    for axis, edges, perpendicular in ((0, horizontal, vertical), (1, vertical, horizontal)):
        for box in edges:
            points = []
            for point in (box[:2], box[2:]):
                fixed = point[1-axis]
                candidates = (other[axis] for other in perpendicular
                              if other[1-axis] - JOIN_TOLERANCE_PT <= fixed <= other[3-axis] + JOIN_TOLERANCE_PT)
                nearest = min(candidates, key=lambda value: abs(value - point[axis]), default=point[axis])
                if abs(nearest - point[axis]) <= JOIN_TOLERANCE_PT:
                    point[axis] = nearest
                points.append(point)
            if points[0] != points[1]:
                paths.append(LineString(points))
    return sorted((shape for shape in polygonize(unary_union(paths)) if shape.area > 2),
                  key=lambda shape: (shape.bounds[1], shape.bounds[0], -shape.area))


def midpoint(box):
    return ((box[0] + box[2]) / 2, (box[1] + box[3]) / 2)


def rows_by_position(items):
    rows = []
    for word in sorted(items, key=lambda word: (midpoint(word['bboxPt'])[1], word['bboxPt'][0])):
        center = midpoint(word['bboxPt'])[1]
        if not rows or center - midpoint(rows[-1][0]['bboxPt'])[1] > 2:
            rows.append([])
        rows[-1].append(word)
    return [sorted(row, key=lambda word: word['bboxPt'][0]) for row in rows]


def spaced_groups(words, gap):
    groups = []
    for word in words:
        if not groups or word['bboxPt'][0] - groups[-1][-1]['bboxPt'][2] > gap:
            groups.append([])
        groups[-1].append(word)
    return groups


def row_y(row):
    return median(midpoint(word['bboxPt'])[1] for word in row)


def has_aligned_start(seed, row, tolerance):
    """A repeated leading lane and two independent aligned peers support a new record."""
    anchor = min(seed)
    if anchor not in row:
        return False
    shared = seed.keys() & row.keys()

    def aligned(column):
        first, last = seed[column][0], seed[column][-1]
        left, right = row[column][0], row[column][-1]
        return min(abs(first['bboxPt'][0]-left['bboxPt'][0]),
                   abs(last['bboxPt'][2]-right['bboxPt'][2])) <= tolerance

    return aligned(anchor) and sum(aligned(column) for column in shared) >= 3


def by_column(row, column_for):
    cells = {}
    for word in row:
        cells.setdefault(column_for(word), []).append(word)
    return cells


def record_starts(rows, column_for, scale):
    if not rows:
        return []
    seed = by_column(rows[0], column_for)
    tolerance = max(3, .65*scale)
    return [0, *(index for index, row in enumerate(rows[1:], 1)
                 if has_aligned_start(seed, by_column(row, column_for), tolerance))]

def open_columns(region, words, width):
    left, top, right, bottom = region.bounds
    if right-left < width*.65 or bottom-top < 45:
        return None
    rows = rows_by_position([w for w in words if region.covers(Point(midpoint(w['bboxPt'])))])
    if len(rows) < 2:
        return None
    header = rows[0]
    scale = median(w['bboxPt'][3]-w['bboxPt'][1] for w in header)
    y = row_y(header)
    if scale <= 0 or y-top > scale*3.1:
        return None
    groups = spaced_groups(header, max(4, scale*.83))
    if len(groups) < 3 or groups[-1][-1]['bboxPt'][2]-groups[0][0]['bboxPt'][0] < width*.49:
        return None
    guides = [(a[-1]['bboxPt'][2]+b[0]['bboxPt'][0])/2 for a,b in zip(groups,groups[1:])]
    edges = [left,*guides,right]
    positions = [[] for _ in groups]
    previous_y = y
    active = []
    seed = None
    tolerance = max(3, .65 * scale)

    def column_for(word):
        return bisect_right(guides, midpoint(word['bboxPt'])[0])

    for row in rows[1:]:
        y = row_y(row)
        gap = y-previous_y
        if gap > scale*(3.7 if seed is None else 2.1):
            # Lanes can justify another record across a spacer, up to a bounded gap.
            if (seed is None or gap > 5*scale
                    or not has_aligned_start(seed, by_column(row, column_for), tolerance)):
                break
        if seed is None:
            seed = by_column(row, column_for)
        active.append(row)
        previous_y = y
        for word in row:
            positions[column_for(word)].append(word['id'])
    if not active or sum(bool(column) for column in positions) < min(3,len(groups)):
        return None
    columns = [{'index':i+1,'leftPt':round(edges[i],3),'rightPt':round(edges[i+1],3),
                'heading':' '.join(w['text'] for w in items),'headingTextIds':[w['id'] for w in items],
                'bodyTextIds':positions[i],'bodyStatus':'value' if positions[i] else 'blank'} for i,items in enumerate(groups)]
    return {'bboxPt': list(region.bounds), 'columns': columns, 'columnGuidesPt': [round(x,3) for x in guides]}


def measure_vector_layout(page):
    shapes = closed_regions(page['lines'])
    if shapes is None:
        return False
    tables = []
    for shape in shapes:
        region_id = f'r{len(page["regions"])+1}'
        page['regions'].append({'id':region_id,'sourceType':'pdf_native','bboxPt':list(shape.bounds),
                                'shapeBasis':'derived','polygonRingsPt':mapping(shape)['coordinates'],
                                'style':{'basis':None,'fillRgb':None}})
        candidate = open_columns(shape, page['text'], page['pageSizePt'][0])
        if candidate:
            tables.append({'regionId':region_id, **candidate})
    if tables:
        # These guides belong to semantic table candidates, never page.lines.
        page['tableCandidates'] = tables
    return True
