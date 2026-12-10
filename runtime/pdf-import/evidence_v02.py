"""Build the versioned, local evidence sidecar from live PDF and OCR reads."""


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


class EvidenceDocument:
    def __init__(self, document_id):
        self.styles = {}
        self.assets = {}
        self.pages = []
        self.warnings = []
        self.document_id = document_id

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

        def add(kind, prefix, source, box, **details):
            items = page[kind]
            items.append({'id': f'{prefix}{len(items) + 1}', 'sourceType': source,
                          'bboxPt': clipped(box, size), **details})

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
                    add('text', 't', 'pdf_native', bounds(word), text=text, granularity='word',
                        confidence=None, observedInkBoxHeightPt=None, runs=runs)
            for edge in pdf_page.edges:
                if not edge.get('stroke') or edge.get('orientation') not in ('h', 'v'):
                    continue
                pattern = (edge.get('dash') or ([], 0))[0] or None
                add('lines', 'l', 'pdf_native', bounds(edge), style={
                    'basis': 'exact', 'pattern': 'dashed' if pattern else 'solid', 'widthPt': edge['linewidth'],
                    'inkRgb': pixel_color(edge.get('stroking_color')), 'dashPatternPt': pattern})
            for widget in native_page.widgets():
                rect = widget.rect * native_page.rotation_matrix
                value = widget.field_value
                if value is not None and not isinstance(value, (str, bool, int, float)):
                    continue
                add('fields', 'f', 'pdf_native', list(rect), observation={
                    'status': 'blank' if value in (None, '') else 'value',
                    'value': None if value in (None, '') else value})

        for image in metadata['images']:
            key = image.get('prepared_asset_key')
            if key:
                self.assets[key] = {'id': key, 'fileName': key + '.png'}
                x, y, w, h = image['pdf_drawn_box_xywh_pt']
                add('images', 'i', 'pdf_native', [x, y, x + w, y + h], assetId=key, geometryBasis='exact')
        if not scan:
            return
        if scan['deskewDegrees']:
            self.warnings.append({'pageNumber': original, 'reason': 'ocr-coordinates-require-deskew-transform'})
            return
        native_words = list(page['text'])
        for line in scan['lines']:
            box = line['boxPt']
            area = (box[2] - box[0]) * (box[3] - box[1])
            if not line['text'].strip() or area <= 0:
                continue
            neighbors = []
            for word in native_words:
                left, top, right, bottom = word['bboxPt']
                if overlap(box, word['bboxPt']) >= .5 * (right - left) * (bottom - top) > 0:
                    neighbors.append(word)
            existing_text = ' '.join(word['text'] for word in sorted(neighbors, key=lambda word: word['bboxPt'][0]))
            if ''.join(existing_text.casefold().split()) == ''.join(line['text'].casefold().split()):
                continue
            add('text', 't', 'ocr', box, text=line['text'], granularity='line',
                confidence=min(1, max(0, line['confidence'] / 100)), observedInkBoxHeightPt=round(box[3] - box[1], 3),
                runs=[{'text': line['text'], 'styleId': self.style_id(basis='estimated')}])
        if scan_only:
            for orientation in ('horizontal', 'vertical'):
                for a, b, c, width in scan[orientation]:
                    box = [a, b, c, b] if orientation == 'horizontal' else [a, b, a, c]
                    add('lines', 'l', 'opencv', box, style={'basis': 'estimated', 'pattern': 'solid',
                        'widthPt': width, 'inkRgb': None, 'dashPatternPt': None})

    def as_dict(self):
        return {'version': '0.2', 'documentId': self.document_id,
                'coordinates': {'unit': 'pt', 'origin': 'top_left', 'bboxOrder': ['left', 'top', 'right', 'bottom']},
                'styles': list(self.styles.values()), 'assets': list(self.assets.values()), 'pages': self.pages}
