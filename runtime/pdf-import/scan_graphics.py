"""Conservatively crop colored artwork on an OCR-aligned RGB scan."""

import math

import cv2
import numpy as np
import pymupdf
from PIL import Image


def color_mask(rgb, text_words):
    red, green, blue = cv2.split(rgb)
    lightest = cv2.max(red, cv2.max(green, blue))
    darkest = cv2.min(red, cv2.min(green, blue))
    # Select colored ink. Leave gray rules and light paper tones out of the mask.
    mask = cv2.inRange(cv2.subtract(lightest, darkest), 28, 255)
    mask[darkest > 178] = 0
    height, width = mask.shape
    for word in text_words:
        left, top, right, bottom = word['box']
        mask[max(0, top):min(height, bottom), max(0, left):min(width, right)] = 0
    return mask


def color_components(mask, sx, sy):
    # Join nearby pen strokes without adding the dilation to the saved region.
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE,
                                       (max(1, round(9 / sx)) | 1, max(1, round(5 / sy)) | 1))
    merged = cv2.dilate(mask, kernel)
    _, labels, stats, _ = cv2.connectedComponentsWithStats(merged, connectivity=8)
    for label, (x, y, width, height, _) in enumerate(stats[1:], 1):
        if width * sx < 12 or height * sy < 10:
            continue
        region = np.s_[y:y + height, x:x + width]
        ys, xs = np.where((labels[region] == label) & (mask[region] > 0))
        if len(xs):
            left, top = x + int(xs.min()), y + int(ys.min())
            right, bottom = x + int(xs.max()) + 1, y + int(ys.max()) + 1
            density = len(xs) / ((right - left) * (bottom - top))
            yield (left, top, right, bottom), density


def union(boxes):
    return (min(box[0] for box in boxes), min(box[1] for box in boxes),
            max(box[2] for box in boxes), max(box[3] for box in boxes))


def logo_with_wordmark(box, lines, sx):
    left, top, right, bottom = box
    for line in lines:
        if any(word['confidence'] < 72 for word in line):
            continue
        text = ' '.join(word['text'] for word in line)
        if not text.isupper() or not 3 <= len(text) <= 32:
            continue
        x0, y0, x1, y1 = union([word['box'] for word in line])
        height = bottom - top
        if (0 <= x0 - right <= min(right - left, 30 / sx)
                and x1 - x0 <= 4 * (right - left)
                and min(y1, bottom) - max(y0, top) >= (y1 - y0) * .75
                and y1 - y0 <= height * .9):
            return union([box, (x0, y0, x1, y1)])
    return box


def color_regions(rgb, lines, sx, sy):
    height, width = rgb.shape[:2]
    text_words = [word for line in lines for word in line if word['confidence'] >= 72]
    mask = color_mask(rgb, text_words)
    if not np.any(mask):
        return []
    logos, pen_strokes = [], []
    for box, density in color_components(mask, sx, sy):
        left, top, right, bottom = box
        w, h = (right - left) * sx, (bottom - top) * sy
        if bottom <= .24 * height and 15 <= h <= 82 and .65 <= w / h <= 1.8 and density >= .40:
            logos.append(box)
        if top >= .56 * height and 11 <= h <= .16 * height * sy and 12 <= w <= .34 * width * sx and .018 <= density <= .26:
            pen_strokes.append(box)

    regions = []
    if len(logos) == 1:
        regions.append(('logo', logo_with_wordmark(logos[0], lines, sx)))
    # A disconnected flourish can belong to the same signature. Abstain when
    # distinct lower-page marks compete instead of guessing from their size.
    if pen_strokes:
        left, top, right, bottom = union(pen_strokes)
        if (24 <= (right - left) * sx <= .34 * width * sx and (bottom - top) * sy <= .16 * height * sy
                and all(max(a[0], b[0]) - min(a[2], b[2]) <= 27 / sx
                        and min(a[3], b[3]) > max(a[1], b[1]) for a in pen_strokes for b in pen_strokes)):
            regions.append(('signature', (left, top, right, bottom)))
    return regions


def capture_graphics(page, dpi, affine, rgb_size, lines, sx, sy, assets):
    width, height = rgb_size
    pixmap = page.get_pixmap(dpi=dpi, colorspace=pymupdf.csRGB, alpha=False)
    rgb = np.frombuffer(pixmap.samples, dtype=np.uint8).reshape(height, width, 3)
    if affine is not None:
        rgb = cv2.warpAffine(rgb, affine, (width, height), flags=cv2.INTER_LINEAR, borderValue=(255, 255, 255))
    observations = []
    for role, (left, top, right, bottom) in color_regions(rgb, lines, sx, sy):
        pad_x, pad_y = math.ceil(2 / sx), math.ceil(2 / sy)
        left, top = max(0, left - pad_x), max(0, top - pad_y)
        right, bottom = min(width, right + pad_x), min(height, bottom + pad_y)
        raster = Image.fromarray(rgb[top:bottom, left:right])
        key = assets.add(raster)
        if key:
            observations.append({
                'role': role, 'prepared_asset_key': key, 'prepared_asset_pixels': list(raster.size),
                'pdf_drawn_box_xywh_pt': [round(value, 3) for value in
                                          (left * sx, top * sy, (right - left) * sx, (bottom - top) * sy)],
            })
    return observations
