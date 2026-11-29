"""Read Core's plain page image and table-cell paint rectangles in PDF points."""
import base64
import json
import sys

import pymupdf


def pdf(encoded):
    return pymupdf.open(stream=base64.b64decode(encoded), filetype="pdf")


def pages(payload):
    colors = {int(k): v for k, v in payload["colors"].items()}
    result = []
    with pdf(payload["plain"]) as paper, pdf(payload["bounds"]) as marked:
        if len(paper) != len(marked):
            raise ValueError("Page count mismatch")
        for page, overlay in zip(paper, marked):
            if page.rect != overlay.rect or page.get_text("words") != overlay.get_text("words"):
                raise ValueError("Page layout mismatch")
            boxes = {}
            for drawing in overlay.get_drawings():
                fill = drawing.get("fill")
                if not fill or len(fill) != 3:
                    continue
                key = int.from_bytes(bytes(round(255 * c) for c in fill), "big")
                if key in colors:
                    boxes[key] = boxes.get(key, pymupdf.Rect()) | drawing["rect"]
            img = page.get_pixmap(matrix=pymupdf.Matrix(1.25, 1.25)).tobytes("png")
            result.append(dict(width=page.rect.width, height=page.rect.height,
                               image="data:image/png;base64," + base64.b64encode(img).decode(),
                               tables=[dict(**colors[k], rect=list(box)) for k, box in boxes.items()]))
    return result


if __name__ == "__main__":
    json.dump({"pages": pages(json.load(sys.stdin.buffer))}, sys.stdout)
