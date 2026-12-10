"""Project measured evidence into edit-ready columns and record cell bindings."""

from native_table_v02 import rows_by_position


def cells_from_ids(columns, ids, words):
    selected = set(ids)
    cells = []
    for column in columns:
        items = [words[key] for key in column['bodyTextIds'] if key in selected]
        cells.append({
            'columnId': column_id(column['index']),
            'status': 'value' if items else 'blank',
            'lineTextIds': [[word['id'] for word in row] for row in rows_by_position(items)],
        })
    return cells


def column_id(index):
    return f'column-{index}'


def editable_closed_tables(page):
    candidates = page.get('tableCandidates', [])
    if not candidates:
        return []
    words = {word['id']: word for word in page['text']}
    return [
        {
            'id': f"table-{table['regionId']}",
            'basis': 'closed_region',
            'regionId': table['regionId'],
            'bboxPt': table['bboxPt'],
            'columns': [
                {'id': column_id(column['index']), 'leftPt': column['leftPt'], 'rightPt': column['rightPt'],
                 'heading': column['heading'], 'headingTextIds': [column['headingTextIds']]}
                for column in table['columns']
            ],
            'records': [
                {'id': block['id'], 'cells': cells_from_ids(table['columns'], block['textIds'], words)}
                for block in page.get('readingOrder', [])
                if block['kind'] == 'table_record' and block['regionId'] == table['regionId']
            ],
            'columnGuides': [{'xPt': x, 'observedStrokeId': None} for x in table['columnGuidesPt']],
            'supportStrokeIds': [],
            'bodyEnd': {'status': 'bounded_by_region', 'lineId': None, 'yPt': table['bboxPt'][3]},
            'reviewTextIds': [],
            'reviewReasons': [],
        }
        for table in candidates
    ]



def editable_open_table(page, heading):
    from open_records_v02 import find_open_records

    measured = find_open_records(page, heading) or {
        'records': [], 'bodyBoxPt': None, 'closingStrokeId': None,
        'nonRecords': [], 'unassigned': [], 'reviewReasons': ['no-supported-body-record'],
    }
    words = {item['id']: item['text'] for item in page['text']}
    left, top, right, _ = heading['headerBoxPt']
    guides = heading['columnGuides']
    edges = [left, *(guide['xPt'] for guide in guides), right]
    columns = [
        {'id': column_id(index + 1), 'leftPt': edges[index], 'rightPt': edges[index + 1],
         'heading': ' / '.join(' '.join(words[item] for item in line) for line in lines),
         'headingTextIds': lines}
        for index, lines in enumerate(heading['headings'])
    ]
    close = measured['closingStrokeId']
    closing_y = next((item['bboxPt'][1] for item in page['lines'] if item['id'] == close), None)
    return {
        'id': 'table-open-1',
        'basis': 'ruled_heading',
        'regionId': None,
        'bboxPt': [left, top, right, closing_y] if closing_y is not None else heading['headerBoxPt'],
        'observedBodyBoxPt': measured['bodyBoxPt'],
        'columns': columns,
        'records': [
            {'id': f'table-open-1-record-{index}', 'cells': [
                {'columnId': column_id(cell['columnIndex']), 'status': 'value' if cell['lines'] else
                 'blank' if close and not measured['reviewReasons'] else 'unresolved',
                 'lineTextIds': [line['textIds'] for line in cell['lines']]}
                for cell in record['cells']
            ]}
            for index, record in enumerate(measured['records'], 1)
        ],
        'columnGuides': guides,
        'supportStrokeIds': heading['supportStrokeIds'],
        'bodyEnd': {'status': 'observed_rule' if closing_y is not None else 'unresolved',
                    'lineId': close, 'yPt': closing_y},
        'reviewTextIds': list(dict.fromkeys(key for item in measured['unassigned'] for key in item['textIds'])),
        'reviewReasons': measured['reviewReasons'],
        'reviewGroups': measured['unassigned'],
        **({'nonRecordBlocks': [
            {'id': f'table-open-1-summary-{index}', 'textIds': item['textIds']}
            for index, item in enumerate(measured['nonRecords'], 1)
        ]} if measured['nonRecords'] else {}),
    }


def attach_editable_tables(page):
    tables = editable_closed_tables(page)
    if not tables:
        from open_heading_v02 import find_heading

        heading = find_heading(page)
        if heading:
            tables.append(editable_open_table(page, heading))
    if tables:
        page['editableTables'] = tables
