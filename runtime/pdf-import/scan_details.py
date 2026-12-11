"""Measure periodic strokes and crop isolated color graphics from OCR rasters."""

from statistics import median

import cv2
import numpy as np
import pymupdf
from PIL import Image


def components(mask):
    return cv2.connectedComponentsWithStats(mask, connectivity=8)[2][1:]


def periodic_tracks(mask, cross_scale, along_scale):
    marks = []
    for x, y, w, h, _ in components(mask):
        if .20 <= w * cross_scale <= 1.5 and .45 <= h * along_scale <= 2.5:
            marks.append(((x + w / 2) * cross_scale, y * along_scale, (y + h) * along_scale, w * cross_scale))
    tracks = []
    for mark in sorted(marks):
        if not tracks or mark[0] - tracks[-1][0][0] > .65:
            tracks.append([])
        tracks[-1].append(mark)
    for track in tracks:
        ordered = sorted(track, key=lambda mark: mark[1])
        run = []
        for mark in ordered:
            if run and not 1.6 <= mark[1] - run[-1][1] <= 6:
                if len(run) >= 8:
                    yield run, ordered
                run = []
            run.append(mark)
        if len(run) >= 8:
            yield run, ordered


def periodic_rules(ink, sx, sy):
    for axis, bitmap, cross, along in (('vertical', ink, sx, sy), ('horizontal', ink.T.copy(), sy, sx)):
        for run, track in periodic_tracks(bitmap, cross, along):
            periods = [right[1] - left[1] for left, right in zip(run, run[1:])]
            period = median(periods)
            if max(abs(distance - period) for distance in periods) > .65:
                continue
            position = median(mark[0] for mark in run)
            first, last_start, last = run[0][1], run[-1][1], run[-1][2]
            # Allow a few omitted marks where another object crosses a proven periodic stroke.
            for mark in track:
                if mark[1] <= last_start:
                    continue
                distance = mark[1] - last_start
                steps = round(distance / period)
                if steps > 3:
                    break
                if steps >= 1 and abs(distance - steps * period) <= .75:
                    last_start, last = mark[1], mark[2]
            width = median(mark[3] for mark in run)
            dash = median(mark[2] - mark[1] for mark in run)
            if not 0 < dash < period:
                continue
            points = [(position, first), (position, last)] if axis == 'vertical' else [(first, position), (last, position)]
            yield {'pointsPt': points, 'widthPt': round(width, 3),
                   'dashPatternPt': [round(dash, 3), round(period - dash, 3)]}


def dashed_rules(gray, sx, sy):
    threshold, ink = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV | cv2.THRESH_OTSU)
    rules = list(periodic_rules(ink, sx, sy))
    if threshold >= 216:
        return rules
    # Thin vector strokes can rasterize as light gray after antialiasing.
    cv2.threshold(gray, 216, 255, cv2.THRESH_BINARY_INV, dst=ink)
    for candidate in periodic_rules(ink, sx, sy):
        start, end = candidate['pointsPt']
        axis = 1 if start[0] == end[0] else 0
        cross = 1 - axis
        if any(abs(a[cross] - start[cross]) <= .8 and abs(b[cross] - end[cross]) <= .8
               and min(b[axis], end[axis]) > max(a[axis], start[axis])
               for a, b in (rule['pointsPt'] for rule in rules)):
            continue
        rules.append(candidate)
    return rules


def color_details(page, dpi, affine, sx, sy, assets, lines):
    pixmap = page.get_pixmap(dpi=dpi, colorspace=pymupdf.csRGB, alpha=False)
    samples = pixmap.samples_mv
    rgb = np.frombuffer(samples, dtype=np.uint8).reshape(pixmap.height, pixmap.width, 3)
    if affine is not None:
        rgb = cv2.warpAffine(rgb, affine, (pixmap.width, pixmap.height), borderValue=(255, 255, 255))
    # Analyze a reduced copy; keep the original resolution for accepted crops.
    reduction = min(1, 150 / dpi)
    preview = cv2.resize(rgb, None, fx=reduction, fy=reduction, interpolation=cv2.INTER_AREA) if reduction < 1 else rgb
    hsv = cv2.cvtColor(preview, cv2.COLOR_RGB2HSV)
    raw = cv2.inRange(hsv, (0, 25, 0), (179, 255, 250))
    joined = cv2.morphologyEx(raw, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))
    candidates = []
    px_to_source_x = pixmap.width / preview.shape[1]
    px_to_source_y = pixmap.height / preview.shape[0]
    for x, y, w, h, _ in components(joined):
        width, height = w * px_to_source_x * sx, h * px_to_source_y * sy
        if not (16 <= width <= 130 and 16 <= height <= 130 and .55 <= width / height <= 1.8):
            continue
        roi = cv2.cvtColor(preview[y:y+h, x:x+w], cv2.COLOR_RGB2GRAY)
        colored = raw[y:y+h, x:x+w] > 0
        if colored.mean() < .025 or ((roi < 204) & ~colored).mean() < .05:
            continue
        left = max(0, round(x * px_to_source_x - 1.5 / sx))
        top = max(0, round(y * px_to_source_y - 1.5 / sy))
        right = min(pixmap.width, round((x + w) * px_to_source_x + 1.5 / sx))
        bottom = min(pixmap.height, round((y + h) * px_to_source_y + 1.5 / sy))
        key = assets.add(Image.fromarray(rgb[top:bottom, left:right]))
        if key:
            candidates.append({'assetId': key, 'boxPt': [left * sx, top * sy, right * sx, bottom * sy]})
    text_colors = []
    for line in lines:
        left, top, right, bottom = line['boxPt']
        region = rgb[max(0, round(top / sy)):round(bottom / sy), max(0, round(left / sx)):round(right / sx)]
        if not region.size:
            text_colors.append(None)
            continue
        gray = cv2.cvtColor(region, cv2.COLOR_RGB2GRAY)
        ink = region[gray < np.percentile(gray, 80) * .72]
        text_colors.append(np.percentile(ink, 25, axis=0).astype(int).tolist() if len(ink) >= 4 else None)
    return candidates, text_colors
