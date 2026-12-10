"""Link native form regions, reading blocks, and table text by stable page-local IDs."""

from statistics import median

from shapely.geometry import Point, Polygon
from shapely.strtree import STRtree

from native_table_v02 import midpoint, record_starts, rows_by_position, spaced_groups


def ids(words):
    return [word['id'] for word in words]


def flatten(lines):
    return [word for line in lines for word in line]


def text_height(word):
    return word['bboxPt'][3] - word['bboxPt'][1]


def label_candidate(rows, styles):
    if not rows:
        return None
    first = rows[0]
    scale = median(map(text_height, first))
    groups = spaced_groups(first, max(8, scale * 1.5))
    if len(rows) == 1 and len(groups) == 2:
        return groups
    if len(rows) != 2 or len(groups) != 1:
        return None
    second = rows[1]
    same_left = abs(first[0]['bboxPt'][0] - second[0]['bboxPt'][0]) <= scale
    label_face = all('bold' in (styles[w['runs'][0]['styleId']]['fontFamily'] or '').casefold() for w in first)
    if same_left and label_face and len(first) < len(second):
        return first, second
    return None


def trailing_order(words):
    rows = rows_by_position(words)
    scale = median(map(text_height, rows[0]))
    groups = spaced_groups(rows[0], max(8, 1.5*scale))
    if len(groups) != 2:
        return flatten(rows)
    gutter = (groups[0][-1]['bboxPt'][2] + groups[1][0]['bboxPt'][0]) / 2
    for word in flatten(rows[1:]):
        left, _, right, _ = word['bboxPt']
        if left < gutter < right:
            return flatten(rows)
        groups[int(left >= gutter)].append(word)
    return flatten(groups)


def attach_reading_evidence(page, styles):
    if not page['regions']:
        return
    shapes = {}
    enclosed = {}
    for r in page['regions']:
        rings = r['polygonRingsPt']
        if rings:
            shapes[r['id']] = Polygon(rings[0], rings[1:])
            enclosed[r['id']] = Polygon(rings[0])
    text_by_region = {region: [] for region in shapes}
    image_by_region = {region: [] for region in shapes}
    relations = []
    groups = []
    by_id = {item['id']: item for item in page['text']}
    keys = list(shapes)
    shape_index = STRtree(list(shapes.values()))
    shell_index = STRtree(list(enclosed.values()))
    for region, shell in enclosed.items():
        parents = (keys[index] for index in shell_index.query(shell, predicate='covered_by'))
        parent = min((key for key in parents if enclosed[key].area > shell.area),
                     key=lambda key: enclosed[key].area, default=None)
        if parent:
            relations.append({'kind':'contains_region','fromId':parent,'toIds':[region], 'basis':'polygon_enclosure'})

    def group_by_region(items, buckets):
        outside = []
        for item in items:
            center = Point(midpoint(item['bboxPt']))
            candidates = (keys[index] for index in shape_index.query(center, predicate='covered_by'))
            owner = min(candidates,
                        key=lambda key: shapes[key].area, default=None)
            if owner:
                buckets[owner].append(item)
            else:
                outside.append(item)
        return outside

    outside = group_by_region(page['text'], text_by_region)
    # A full-page background is a page-level asset even when its center falls in a table.
    group_by_region((im for im in page['images'] if im.get('layer') != 'background'), image_by_region)
    tables = {table['regionId']: table for table in page.get('tableCandidates', [])}
    style_by_id = {style['id']: style for style in styles}

    def reading_block(kind, region, words, block_id=None):
        return {'id':block_id or f'b{len(groups)+1}', 'kind':kind, 'regionId':region, 'textIds':ids(words)}

    def add_blocks(blocks, words):
        position = min((w['bboxPt'][1],w['bboxPt'][0]) for w in words)
        groups.append((position, blocks))

    for i, row in enumerate(rows_by_position(outside), 1):
        add_blocks([reading_block('unframed_text', None, row, f'outside-{i}')], row)
    for region, words in text_by_region.items():
        for kind, contents in (('contains_text', words), ('contains_image', image_by_region[region])):
            if contents:
                relations.append({'kind':kind,'fromId':region,'toIds':ids(contents),'basis':'within_region'})
        if not words:
            continue
        table = tables.get(region)
        if not table:
            rows = rows_by_position(words)
            add_blocks([reading_block('region',region,flatten(rows))], words)
            candidate = label_candidate(rows, style_by_id)
            if candidate:
                label, value = candidate
                relations.append({'kind':'label_value_candidate','fromId':label[0]['id'],'labelTextIds':ids(label),
                                  'toIds':ids(value),'basis':'within_region_alignment'})
            continue
        header = []
        body = []
        lane = {}
        for col in table['columns']:
            header.extend(by_id[key] for key in col['headingTextIds'])
            rows = rows_by_position([by_id[key] for key in col['bodyTextIds']])
            col['bodyLineTextIds'] = [ids(row) for row in rows]
            items = flatten(rows)
            body.extend(items)
            lane.update((word['id'], col['index']) for word in items)
        blocks = [reading_block('table_header',region,header,f'head-{region}')]
        body_rows = rows_by_position(body)
        starts = record_starts(body_rows, lambda word: lane[word['id']], median(map(text_height, body)))
        for index, (start, end) in enumerate(zip(starts, starts[1:] + [len(body_rows)]), 1):
            record_id = f'record-{region}' if index == 1 else f'record-{region}-{index}'
            record_words = sorted(flatten(body_rows[start:end]), key=lambda word: lane[word['id']])
            blocks.append(reading_block('table_record', region, record_words, record_id))
            relations.append({'kind':'record_in_table','fromId':record_id,'toIds':[region],'basis':'column_alignment'})
        claimed = set(ids(header)+ids(body))
        joint = max(w['bboxPt'][3] for w in body)
        height = median(text_height(w) for w in body)
        rest = [w for w in words if w['id'] not in claimed]
        summary = [w for w in rest if w['bboxPt'][1] - joint > 2.5*height
                   and shapes[region].bounds[3] - w['bboxPt'][3] <= 4*height]
        if summary:
            ordered = trailing_order(summary)
            relations.append({'kind':'summary_candidate','fromId':region,'toIds':ids(ordered),'basis':'trailing_position_in_region'})
        if rest:
            order = trailing_order(rest) if len(summary) == len(rest) else flatten(rows_by_position(rest))
            blocks.append(reading_block('table_non_record',region,order,f'trailing-{region}'))
        add_blocks(blocks, words)
    page['relationships'] = relations
    page['readingOrder'] = [block for _, blocks in sorted(groups, key=lambda group:group[0]) for block in blocks]
