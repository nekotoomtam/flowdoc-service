"""Conservative heading-only fallback for wide horizontal rules around an open table.

The output is an inference sidecar. It does not create a region, physical stroke,
closed frame, record, or a content/lifetime boundary.
"""
from bisect import bisect_right
from itertools import pairwise
from statistics import median

from native_table_v02 import rows_by_position, spaced_groups


def center(box, axis):
    return (box[axis] + box[axis+2]) / 2


def groups_for(row):
    scale = median(item['bboxPt'][3]-item['bboxPt'][1] for item in row)
    return spaced_groups(row, max(4, .8*scale))


def bounds(group):
    return group[0]['bboxPt'][0], max(word['bboxPt'][2] for word in group)


def candidate(above, below, rows, verticals, width):
    al, top, ar, _ = above['bboxPt']
    bl, bottom, br, _ = below['bboxPt']
    left, right = max(al,bl), min(ar,br)
    heading_rows = [row for y,row in rows if top+1<y<bottom-1]
    if not 1<=len(heading_rows)<=3:
        return None
    grouped = [groups_for(row) for row in heading_rows]
    count = max(map(len,grouped))
    widest = [groups for groups in grouped if len(groups)==count]
    if count<3 or count>10:
        return None
    primary = widest[0]
    if bounds(primary[-1])[1]-bounds(primary[0])[0]<width*.5:
        return None
    guesses = []
    for a,b in pairwise(primary):
        r,l = bounds(a)[1],bounds(b)[0]
        painted = [line for line in verticals if r<=line['bboxPt'][0]<=l
                   and line['bboxPt'][1]<=top+2 and line['bboxPt'][3]>=bottom-2]
        line = painted[0] if len(painted)==1 else None
        guesses.append({'xPt': round(line['bboxPt'][0] if line else (r+l)/2,3),
                        'observedStrokeId': line['id'] if line else None})
    separators = [guide['xPt'] for guide in guesses]
    headings = [[] for _ in primary]
    for groups in grouped:
        claimed = set()
        for group in groups:
            l,r = bounds(group)
            col = bisect_right(separators,(l+r)/2)
            if col in claimed or any(l<x<r for x in separators):
                return None
            claimed.add(col)
            headings[col].append(group)
    follow = [row for y,row in rows if bottom+1<y<bottom+48]
    first_items = [item for row in follow for item in row]
    fill = {bisect_right(separators,center(item['bboxPt'],0)) for item in first_items
            if left<=center(item['bboxPt'],0)<=right}
    if len(fill)<min(3,count):
        return None
    strength=3*count+len(fill)+sum(guide['observedStrokeId'] is not None for guide in guesses)
    return {'headerBoxPt':[left,top,right,bottom], 'supportStrokeIds':[above['id'],below['id']],
            'columnGuides':guesses,'nearbyOccupiedLanes':len(fill),'score':strength,
            'headings':[[[item['id'] for item in line] for line in col] for col in headings]}


def find_heading(page):
    """Return candidate only when one plausible ruled band wins clearly."""
    width=page['pageSizePt'][0]
    native=[line for line in page['lines'] if line['sourceType']=='pdf_native' and line['style']['pattern']=='solid']
    horizontal=sorted((line for line in native if (b:=line['bboxPt'])[1]==b[3] and b[2]-b[0]>=.72*width),
                      key=lambda line:line['bboxPt'][1])
    vertical=[line for line in native if (b:=line['bboxPt'])[0]==b[2]]
    by_y=rows_by_position(word for word in page['text'] if word['sourceType']=='pdf_native')
    rows=[(median(center(item['bboxPt'],1) for item in row),row) for row in by_y]
    proposed=[]
    for upper,lower in pairwise(horizontal):
        a,b=upper['bboxPt'],lower['bboxPt']
        if not 12<=b[1]-a[1]<=44 or max(abs(a[i]-b[i]) for i in (0,2))>width*.04:
            continue
        result=candidate(upper,lower,rows,vertical,width)
        if result:
            proposed.append(result)
    proposed.sort(key=lambda entry:-entry['score'])
    if not proposed or (len(proposed)>1 and proposed[0]['score']-proposed[1]['score']<4):
        return None
    return proposed[0]
