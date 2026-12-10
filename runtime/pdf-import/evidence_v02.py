"""Build the versioned, local evidence sidecar from live PDF and OCR reads."""

import pymupdf

from native_assets_v02 import painted_images, saved_asset
from spacing_v02 import measure_spacing, native_word_baseline


def pixel_color(value):
    if isinstance(value, (tuple, list)) and len(value) == 3:
        return [round(channel * 255) for channel in value]
    return None


def clipped(box, size):
    width, height = size
    left, top, right, bottom = box
    return [round(max(0, min(edge, limit)), 3)
            for edge, limit in zip((left, top, right, bottom), (width, height, width, height))]


def bounds(obj):
    return [obj[key] for key in ('x0', 'top', 'x1', 'bottom')]


def overlap(a, b):
    return max(0, min(a[2], b[2]) - max(a[0], b[0])) * max(0, min(a[3], b[3]) - max(a[1], b[1]))


def box_corners(box):
    left, top, right, bottom = box
    return [(left, top), (right, top), (right, bottom), (left, bottom)]


def box_area(box):
    return (box[2] - box[0]) * (box[3] - box[1])


def point_in_box(point, box):
    return box[0] <= point[0] <= box[2] and box[1] <= point[1] <= box[3]


def source_offset(native_page):
    # MuPDF renders the rotated CropBox. The evidence canvas is the rotated MediaBox.
    crop, media = native_page.cropbox, native_page.mediabox
    left, right = crop.x0 - media.x0, crop.x1 - media.x0
    top, bottom = crop.y0, crop.y1
    return {
        0: (left, top),
        90: (media.height - bottom, left),
        180: (media.width - right, media.height - bottom),
        270: (top, media.width - right),
    }[native_page.rotation]


def map_points(matrix, points):
    a, b, c, d, e, f = matrix
    return [[a*x + b*y + c, d*x + e*y + f] for x, y in points]


def enclosing_box(points):
    xs, ys = zip(*points)
    return [min(xs), min(ys), max(xs), max(ys)]


class EvidenceDocument:
    def __init__(self, document_id, raster_assets, native_assets):
        self.styles = {}
        self.assets = {}
        self.pages = []
        self.warnings = []
        self.document_id = document_id
        self.raster_assets = raster_assets
        self.native_assets = native_assets
        self.saved_images = {}

    def style_id(self, font=None, size=None, ink=None, *, basis):
        key = (font, size, tuple(ink) if ink is not None else None, basis)
        if key not in self.styles:
            self.styles[key] = {'id': f's{len(self.styles) + 1}', 'basis': basis,
                                'fontFamily': font, 'fontSizePt': size, 'fontWeight': None, 'inkRgb': ink}
        return self.styles[key]['id']

    def append_page(self, pdf_page, native_page, metadata, scan, scan_only, mixed):
        original = metadata['originalPage']
        size = metadata['page_size_pt']
        page = {'id': f'p{original}', 'pageNumber': original, 'pageSizePt': size,
                'sourceType': 'image_pdf' if scan_only else 'mixed' if mixed else 'pdf_native',
                'text': [], 'lines': [], 'regions': [], 'images': [], 'fields': []}
        self.pages.append(page)
        baselines = {}
        line_sizes = {}
        offset_x, offset_y = source_offset(native_page)
        viewport = clipped([offset_x, offset_y, offset_x + native_page.rect.width,
                            offset_y + native_page.rect.height], size)

        def add(kind, prefix, source, box, **details):
            items = page[kind]
            items.append({'id': f'{prefix}{len(items) + 1}', 'sourceType': source,
                          'bboxPt': clipped(box, size), **details})
            return items[-1]['id']

        if not scan_only:
            for word in pdf_page.extract_words(return_chars=True):
                runs = []
                for char in word['chars']:
                    if not char['text']:
                        continue
                    style = self.style_id(char['fontname'], round(char['size'], 3),
                                          pixel_color(char.get('non_stroking_color')), basis='exact')
                    if runs and runs[-1]['styleId'] == style:
                        runs[-1]['text'] += char['text']
                    else:
                        runs.append({'text': char['text'], 'styleId': style})
                if runs:
                    text = ''.join(run['text'] for run in runs)
                    key = add('text', 't', 'pdf_native', bounds(word), text=text, granularity='word',
                              confidence=None, observedInkBoxHeightPt=None, runs=runs)
                    baseline = native_word_baseline(word['chars'], pdf_page.height + pdf_page.mediabox[1])
                    if baseline is not None and 0 <= baseline <= size[1]:
                        baselines[key] = baseline
            for edge in pdf_page.edges:
                if not edge.get('stroke') or edge.get('orientation') not in ('h', 'v'):
                    continue
                pattern = (edge.get('dash') or ([], 0))[0] or None
                add('lines', 'l', 'pdf_native', bounds(edge), style={
                    'basis': 'exact', 'pattern': 'dashed' if pattern else 'solid', 'widthPt': edge['linewidth'],
                    'inkRgb': pixel_color(edge.get('stroking_color')), 'dashPatternPt': pattern})
            for widget in native_page.widgets():
                rect = widget.rect * native_page.rotation_matrix
                dx, dy = source_offset(native_page)
                value = widget.field_value
                if value is not None and not isinstance(value, (str, bool, int, float)):
                    continue
                add('fields', 'f', 'pdf_native', [rect.x0 + dx, rect.y0 + dy, rect.x1 + dx, rect.y1 + dy], observation={
                    'status': 'blank' if value in (None, '') else 'value',
                    'value': None if value in (None, '') else value})

        if not scan_only:
            from native_table_v02 import measure_vector_layout

            if not measure_vector_layout(page):
                self.warnings.append({'pageNumber': original, 'reason': 'vector-topology-edge-limit'})
            rendered_text = [list(pymupdf.Rect(word[:4]) * native_page.rotation_matrix)
                             for word in native_page.get_text('words')] if scan else []
            raster_text_count = 0
            if scan:
                for line in scan['lines']:
                    aligned = enclosing_box(map_points(scan['deskewedToRenderedPt'], box_corners(line['boxPt'])))
                    if not any(overlap(aligned, rect) > 0 for rect in rendered_text):
                        raster_text_count += 1
            for image, order, layer in painted_images(native_page):
                rect = pymupdf.Rect(image['bbox']) * native_page.rotation_matrix
                if (raster_text_count >= 3 and raster_text_count > len(rendered_text) / 2
                        and rect.get_area() >= .75 * native_page.rect.get_area()):
                    # A mixed page can carry the form as pixels plus an overlaid native title.
                    # Do not also emit that text-bearing scan as a reusable background.
                    continue
                xref = image['xref']
                if xref not in self.saved_images:
                    self.saved_images[xref] = saved_asset(native_page.parent, image, self.native_assets)
                key = self.saved_images[xref]
                if key is None:
                    for observed in metadata['images']:
                        x, y, w, h = observed['pdf_drawn_box_xywh_pt']
                        if max(abs(a - b) for a, b in zip((x, y, x + w, y + h), rect)) <= 1:
                            key = observed.get('prepared_asset_key')
                            if key is not None:
                                break
                if key is None:
                    self.warnings.append({'pageNumber': original, 'reason': 'native-image-unavailable'})
                    continue
                self.assets[key] = {'id': key, 'fileName': key + '.png'}
                add('images', 'i', 'pdf_native', [rect.x0 + offset_x, rect.y0 + offset_y, rect.x1 + offset_x, rect.y1 + offset_y],
                    assetId=key, geometryBasis='exact', paintOrder=order, layer=layer)
        if not scan:
            self.attach_reading_evidence(page)
            page['spacing'] = measure_spacing(page, baselines, viewport)
            return
        matrix = scan['deskewedToRenderedPt'][:]
        matrix[2] += offset_x
        matrix[5] += offset_y
        page['ocrToSourcePt'] = matrix

        def source_geometry(points):
            width, height = size
            return [[round(max(0, min(x, width)), 3), round(max(0, min(y, height)), 3)]
                    for x, y in map_points(matrix, points)]
        graphic_boxes = []
        for graphic in scan['graphics']:
            geometry = source_geometry(box_corners(graphic['boxPt']))
            box = enclosing_box(geometry)
            graphic_boxes.append(box)
            if any(overlap(box, item['bboxPt']) >= .75 * max(box_area(box), box_area(item['bboxPt']))
                   for item in page['images']):
                continue
            key = graphic['assetId']
            self.assets[key] = {'id': key, 'fileName': key + '.png'}
            add('images', 'i', 'opencv', box, assetId=key, geometryBasis='estimated', paintOrder=None, layer='unknown')

        native_words = list(page['text'])
        for line, ink in zip(scan['lines'], scan['textInk'], strict=True):
            palette = [min(255, round(value / 16) * 16) for value in ink] if ink else None
            geometry = source_geometry(box_corners(line['boxPt']))
            box = enclosing_box(geometry)
            area = box_area(box)
            if (not line['text'].strip() or area <= 0
                    or any(overlap(box, graphic) >= .75 * area for graphic in graphic_boxes)):
                continue
            neighbors = []
            for word in native_words:
                left, top, right, bottom = word['bboxPt']
                if overlap(box, word['bboxPt']) >= .5 * (right - left) * (bottom - top) > 0:
                    neighbors.append(word)
            existing_text = ' '.join(word['text'] for word in sorted(neighbors, key=lambda word: word['bboxPt'][0]))
            if ''.join(existing_text.casefold().split()) == ''.join(line['text'].casefold().split()):
                continue
            key = add('text', 't', 'ocr', box, text=line['text'], granularity='line',
                      confidence=min(1, max(0, line['confidence'] / 100)), observedInkBoxHeightPt=round(line['boxPt'][3] - line['boxPt'][1], 3),
                      geometryPt=geometry, observedInkRgb=ink,
                      runs=[{'text': line['text'], 'styleId': self.style_id(ink=palette, basis='estimated')}])
            if 'baselinePointPt' in line:
                _, baseline = map_points(matrix, [line['baselinePointPt']])[0]
                if box[1] - 2 <= baseline <= box[3] + 2 and 0 <= baseline <= size[1]:
                    baselines[key] = baseline
                line_sizes[key] = line['lineSizePt']
        native_lines = list(page['lines'])

        def add_raster_line(points, width, dash=None):
            geometry = source_geometry(points)
            box = enclosing_box(geometry)
            if any(all(point_in_box(point, graphic) for point in geometry) for graphic in graphic_boxes):
                return
            pattern = 'dashed' if dash else 'solid'
            if any(line['style']['pattern'] == pattern
                   and max(abs(a - b) for a, b in zip(box, line['bboxPt'])) <= 1.5 for line in native_lines):
                return
            add('lines', 'l', 'opencv', box, geometryPt=geometry, style={'basis': 'estimated', 'pattern': pattern,
                'widthPt': width, 'inkRgb': None, 'dashPatternPt': dash})

        for orientation in ('horizontal', 'vertical'):
            for a, b, c, width in scan[orientation]:
                points = [(a, b), (c, b)] if orientation == 'horizontal' else [(a, b), (a, c)]
                add_raster_line(points, width)
        for line in scan['dashed']:
            add_raster_line(line['pointsPt'], line['widthPt'], line['dashPatternPt'])
        self.attach_reading_evidence(page)
        page['spacing'] = measure_spacing(page, baselines, viewport, line_sizes)

    def attach_reading_evidence(self, page):
        if page['regions']:
            from native_reading_v02 import attach_reading_evidence

            attach_reading_evidence(page, self.styles.values())
        if page['sourceType'] != 'image_pdf':
            from editable_table_v02 import attach_editable_tables

            attach_editable_tables(page)

    def as_dict(self):
        return {'version': '0.2', 'documentId': self.document_id,
                'coordinates': {'unit': 'pt', 'origin': 'top_left', 'bboxOrder': ['left', 'top', 'right', 'bottom']},
                'styles': list(self.styles.values()), 'assets': list(self.assets.values()), 'pages': self.pages}
