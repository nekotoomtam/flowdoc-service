"""Inspect the PDF painting sequence independently of an image's stored bytes."""

from io import BytesIO

from PIL import Image
import pymupdf


def same_bounds(a, b):
    return max(abs(x - y) for x, y in zip(a, b)) <= .25


def intersects(a, b):
    return min(a[2], b[2]) > max(a[0], b[0]) and min(a[3], b[3]) > max(a[1], b[1])


def painted_images(page):
    events = page.get_bboxlog()
    images = [(i, box) for i, (kind, box) in enumerate(events) if kind == 'fill-image']
    text = [(run['seqno'], char[3]) for run in page.get_texttrace()
            if run['type'] in (0, 1) and run.get('opacity', 1) > 0
            for char in run['chars'] if char[0] > 32]
    used = set()
    for image in page.get_image_info(xrefs=True):
        box = image['bbox']
        order = next((i for i, item in images if i not in used and same_bounds(box, item)), None)
        if order is not None:
            used.add(order)
        overlaps = [i for i, item in text if intersects(box, item)]
        layer = 'unknown'
        if overlaps and order is not None:
            if order < min(overlaps):
                layer = 'background'
            elif order > max(overlaps):
                layer = 'foreground'
        yield image, order, layer


def saved_asset(document, image, store):
    xref = image['xref']
    if not xref or image['width'] * image['height'] > 12_000_000:
        return None
    pixmap = pymupdf.Pixmap(document, xref)
    smask = (document.extract_image(xref) or {}).get('smask')
    if smask and not pixmap.alpha:
        pixmap = pymupdf.Pixmap(pixmap, pymupdf.Pixmap(document, smask))
    if pixmap.colorspace is None:
        return None
    if pixmap.colorspace.n not in (1, 3):
        pixmap = pymupdf.Pixmap(pymupdf.csRGB, pixmap)
    with Image.open(BytesIO(pixmap.tobytes('png'))) as raster:
        return store.add(raster)
