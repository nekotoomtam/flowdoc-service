import argparse
import hashlib
from io import BytesIO
import json
import os
import re
import shutil
import subprocess
import tempfile
import xml.etree.ElementTree as ElementTree
from pathlib import Path

import pdfplumber
import pymupdf
from cell_geometry import page_tables
from PIL import Image, ImageChops, ImageDraw

MAX_BYTES = 20 * 1024 * 1024
MAX_PAGES = 30
MAX_ASSETS = 20


def poppler(program, *args):
    subprocess.run([program, *map(str, args)], capture_output=True, timeout=45, check=True)


def selected_pdf(source, selection, output, scratch):
    with pdfplumber.open(source) as document:
        count = len(document.pages)
    pages = list(range(1, count + 1)) if selection is None else selection
    if not pages or len(pages) > MAX_PAGES or len(set(pages)) != len(pages) or any(p < 1 or p > count for p in pages):
        raise ValueError(f"Select distinct pages in the range 1–{count} (at most {MAX_PAGES})")
    if pages == list(range(1, count + 1)):
        shutil.copyfile(source, output)
    else:
        for page in pages:
            poppler("pdfseparate", "-f", page, "-l", page, source, scratch / "selected-%d.pdf")
        poppler("pdfunite", *(scratch / f"selected-{p}.pdf" for p in pages), output)
    if output.stat().st_size > MAX_BYTES:
        raise ValueError("Selected PDF exceeds the import size limit")
    return pages, count


class Assets:
    def __init__(self, folder, prefix="asset"):
        self.folder = folder
        self.prefix = prefix
        self.files = {}

    def add(self, raster):
        buffer = BytesIO()
        raster.save(buffer, format="PNG")
        data = buffer.getvalue()
        digest = hashlib.sha256(data).hexdigest()
        if digest in self.files:
            return self.files[digest]
        if len(self.files) == MAX_ASSETS or len(data) > MAX_BYTES:
            return None
        key = f"{self.prefix}{len(self.files) + 1}"
        (self.folder / f"{key}.png").write_bytes(data)
        self.files[digest] = key
        return key


def drawing(obj):
    return {k: round(float(obj[k]), 3) for k in ("x0", "top", "x1", "bottom", "linewidth") if obj.get(k) is not None}


def text_observations(page):
    observations = []
    for line in page.extract_text_lines(layout=False, return_chars=True):
        used = {}
        for ch in line["chars"]:
            if ch["text"].strip():
                family = re.sub(r"^[A-Z]{6}\+", "", ch["fontname"])
                style = family, round(ch["size"], 2)
                used[style] = used.get(style, 0) + 1
        if used:
            observations.append({
                "sample": line["text"], "left_pt": round(line["x0"], 2), "top_pt": round(line["top"], 2),
                "font_styles": [
                    {"name": family, "size_pt": size, "non_space_glyphs": count}
                    for (family, size), count in used.items()
                ],
            })
    return observations


def is_scan_carrier(box, width, height):
    x, y, w, h = box
    visible_width = max(0, min(width, x + w) - max(0, x))
    visible_height = max(0, min(height, y + h) - max(0, y))
    return visible_width * visible_height >= .75 * width * height


def trim_embedded_padding(raster, box):
    x, y, width, height = box
    white = Image.new('RGBA', raster.size, 'white')
    white.alpha_composite(raster)
    difference = ImageChops.difference(white.convert('RGB'), Image.new('RGB', raster.size, 'white'))
    red, green, blue = difference.split()
    ink = ImageChops.lighter(ImageChops.lighter(red, green), blue)
    bounds = ink.point(lambda value: 255 if value > 24 else 0).getbbox()
    if not bounds:
        return raster, box
    sx, sy = width / raster.width, height / raster.height
    left, top, right, bottom = bounds
    pad_x, pad_y = max(1, round(1.25 / sx)), max(1, round(1.25 / sy))
    crop = (max(0, left-pad_x), max(0, top-pad_y), min(raster.width, right+pad_x), min(raster.height, bottom+pad_y))
    l, t, r, b = crop
    return raster.crop(crop), (x+l*sx, y+t*sy, (r-l)*sx, (b-t)*sy)


def image_observations(page, width, height, assets, scratch, *, scanned, local_form=False):
    observations = []
    for image in page.findall("image"):
        x, y, w, h = (round(float(image.attrib[k]), 3) for k in ("left", "top", "width", "height"))
        if w <= 0 or h <= 0:
            continue
        info = {"pdf_drawn_box_xywh_pt": [x, y, w, h]}
        if scanned and is_scan_carrier((x, y, w, h), width, height):
            info["role_candidate"] = "scan carrier; match independent cropped graphics in scan evidence"
        elif w > .95 * width and h > .95 * height:
            info["role_candidate"] = "page-sized raster; verify whether background or scanned page"
        else:
            source = Path(image.attrib["src"])
            if not source.is_absolute():
                source = scratch / source
            source = source.resolve()
            if not source.is_relative_to(scratch.resolve()):
                raise ValueError("Unexpected extracted-image path")
            with Image.open(source) as raster:
                info["asset_pixels"] = list(raster.size)
                # Preserve the drawn aspect ratio, including anisotropic PDF image transforms.
                scale = min(max(raster.width / w, raster.height / h), 2400 / max(w, h))
                img = raster.convert("RGBA").resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.Resampling.LANCZOS)
                if local_form:
                    img, content_box = trim_embedded_padding(img, (x, y, w, h))
                    info['content_drawn_box_xywh_pt'] = [round(value, 3) for value in content_box]
                key = assets.add(img)
            if key:
                info["prepared_asset_key"] = key
                info["prepared_asset_pixels"] = list(img.size)
        observations.append(info)
    return observations


def source_outlines(page, observations, assets, original_page):
    groups = {}
    for rect in page.rects:
        x, y = rect["x0"], rect["top"]
        w, h = rect["x1"] - x, rect["bottom"] - y
        if not (rect.get("stroke") and not rect.get("fill") and 0 < w <= 32 and 0 < h <= 32):
            continue
        if any(x <= line["left_pt"] < x+w and y <= line["top_pt"] < y+h for line in observations):
            continue
        signature = tuple(round(v * 2) / 2 for v in (w, h, rect.get("linewidth") or .5))
        groups.setdefault(signature, []).append({"page": original_page, "xywh_pt": [x, y, w, h]})
    report = []
    for (w, h, stroke), occurrences in groups.items():
        if len(occurrences) < 2:
            continue
        image = Image.new("RGBA", (max(1, round(w*8)), max(1, round(h*8))), (255, 255, 255, 0))
        ImageDraw.Draw(image).rectangle((0, 0, image.width-1, image.height-1), outline="#000000", width=max(1, round(stroke*8)))
        key = assets.add(image)
        if key:
            report.append({"prepared_asset_key": key, "width_pt": w, "height_pt": h, "stroke_pt": stroke, "occurrences": occurrences})
    return report


def scan_image_page(page, text, native_page):
    for image in page.images:
        box = (image["x0"], image["top"], image["x1"] - image["x0"], image["bottom"] - image["top"])
        if is_scan_carrier(box, page.width, page.height):
            if not text:
                return True
            # OCR added by a scanner may be in an invisible text layer.
            return not any(span["type"] != 3 and span.get("opacity", 1) > 0
                           for span in native_page.get_texttrace())
    return False


def default_ocr_language(tesseract):
    try:
        languages = subprocess.run([tesseract, "--list-langs"], capture_output=True, check=True,
                                   encoding="utf-8", errors="replace", timeout=4).stdout.splitlines()
    except (OSError, subprocess.SubprocessError):
        return "eng"
    return "tha+eng" if {"tha", "eng"}.issubset(line.strip() for line in languages) else "eng"


def scan_runtime():
    configured = os.environ.get("PDF_IMPORT_TESSERACT")
    tesseract = shutil.which(configured or "tesseract")
    if not tesseract and not configured and os.name == "nt":
        installed = Path(os.environ.get("ProgramFiles", "C:/Program Files")) / "Tesseract-OCR" / "tesseract.exe"
        if installed.is_file():
            tesseract = str(installed)
    if not tesseract:
        return None, "tesseract-unavailable"
    try:
        from scan_reader import read_scan
    except ImportError:
        return None, "opencv-unavailable"
    language = os.environ.get("PDF_IMPORT_OCR_LANG")
    language = default_ocr_language(tesseract) if language is None else language.strip()
    if not re.fullmatch(r"[a-zA-Z0-9_]+(?:\+[a-zA-Z0-9_]+)*", language):
        return None, "invalid-ocr-language"
    return (read_scan, tesseract, language), None


def evidence_for(selected, original_pages, assets, scratch, common=None, *, layout_only=False, local_form=False):
    geometry = scratch / "positions.xml"
    poppler("pdftohtml", "-xml", "-noroundcoord", "-zoom", "1", "-fmt", "png", selected, geometry)
    shapes = ElementTree.parse(geometry).getroot().findall("page")
    canvases = []
    if not layout_only and not local_form:
        poppler("pdftoppm", "-gray", "-r", "288", selected, scratch / "page")
        canvases = sorted(scratch.glob("page-*.pgm"), key=lambda path: int(path.stem.rsplit("-", 1)[1]))
        if len(canvases) != len(original_pages):
            raise ValueError("PDF raster count does not match selected pages")
    result = []
    scans, unread, local_native = [], [], []
    legacy_scans = not layout_only or local_form
    runtime = None
    with pdfplumber.open(selected) as pdf, pymupdf.open(selected) as native:
        for page, shape, original in zip(pdf.pages, shapes, original_pages, strict=True):
            text = text_observations(page)
            native_page = native[page.page_number - 1]
            scan_only = scan_image_page(page, text, native_page)
            mixed = (common is not None or local_form) and not scan_only and any(
                (image['x1'] - image['x0']) * (image['bottom'] - image['top']) >= .15 * page.width * page.height
                for image in page.images
            )
            scan = None
            if scan_only or mixed:
                runtime = runtime if runtime is not None else scan_runtime()
                config, unavailable = runtime
                if unavailable:
                    if scan_only and legacy_scans:
                        unread.append({"originalPage": original, "reason": unavailable})
                    if common is not None:
                        common.warnings.append({"pageNumber": original, "reason": unavailable})
                else:
                    read_scan, tesseract, language = config
                    try:
                        scan = read_scan(native_page, original, scratch, tesseract, language,
                                         evidence_assets=common.raster_assets if common is not None else None,
                                         form_assets=assets if scan_only and legacy_scans else None)
                        if scan_only and legacy_scans:
                            legacy_scan = {key: value for key, value in scan.items()
                                           if key not in ("deskewedToRenderedPt", "dashed", "graphics", "textInk", "formGraphics")}
                            legacy_scan["graphics"] = scan.get("formGraphics", [])
                            scans.append(legacy_scan)
                    except (OSError, ValueError, subprocess.SubprocessError):
                        if scan_only and legacy_scans:
                            unread.append({"originalPage": original, "reason": "scan-read-failed"})
                        if common is not None:
                            common.warnings.append({"pageNumber": original, "reason": "scan-read-failed"})
            observed = {"originalPage": original, "page_size_pt": [page.width, page.height]}
            if local_form and not (scan_only or mixed):
                from native_form import observe_native_form
                images = image_observations(shape, page.width, page.height, assets, scratch,
                                            scanned=False, local_form=True)
                observation = observe_native_form(page, native_page, images)
                if observation:
                    local_native.append({"originalPage": original, **observation})
            if layout_only or local_form:
                if common is not None:
                    observed["images"] = image_observations(shape, page.width, page.height, assets, scratch, scanned=scan_only)
                    common.append_page(page, native_page, observed, scan, scan_only, mixed)
                page.close()
                continue
            with Image.open(canvases[page.page_number - 1]) as bitmap:
                rules = writing_rules(page, bitmap, assets)
            result.append({
                "file_page": page.page_number,
                **observed,
                "typography_observations": text,
                "table_observations": None,
                "vector_lines": [drawing(line) for line in page.lines],
                "vector_rectangles": [
                    {**drawing(rect), "fill": bool(rect.get("fill")), "stroke": bool(rect.get("stroke"))}
                    for rect in page.rects
                ],
                "images": image_observations(shape, page.width, page.height, assets, scratch, scanned=scan_only),
                "source_writing_rules": rules,
                "asset_candidates": source_outlines(page, text, assets, original),
            })
            if common is not None:
                common.append_page(page, native_page, result[-1], scan, scan_only, mixed)
            result[-1]["table_observations"] = page_tables(native_page)
    if layout_only and not local_form:
        return None
    evidence = {"coordinates": "PDF points from the top left", "pages": result}
    if local_native:
        evidence["localNativePages"] = local_native
    if scans or unread:
        from scan_layout import group_scanned_pages
        evidence["scanLayouts"] = {
            "coordinates": "PDF points from the top left of the deskewed page",
            **group_scanned_pages(scans),
            "unreadPages": unread,
        }
    return evidence


def writing_rules(page, bitmap, assets):
    runs = []
    chars = sorted((c for c in page.chars if c["text"] == "_"), key=lambda c: (round(c["top"], 2), c["x0"]))
    for ch in chars:
        if runs and abs(ch["x0"] - runs[-1][-1]["x1"]) < .35 and abs(ch["top"] - runs[-1][-1]["top"]) < .15:
            runs[-1].append(ch)
        else:
            runs.append([ch])
    found = []
    for run in runs:
        if len(run) < 4:
            continue
        x0, x1, bottom = run[0]["x0"], run[-1]["x1"], run[0]["bottom"]
        left, right = max(0, round((x0+1)*4)), min(bitmap.width, round((x1-1)*4))
        if right <= left:
            continue
        raster = bitmap.load()
        ink = [
            y for y in range(max(0, round((bottom-3)*4)), min(bitmap.height, round((bottom+2)*4)))
            if sum(raster[x, y] < 145 for x in range(left, right)) >= .70*(right-left)
        ]
        if ink:
            width, thickness = round(x1-x0, 2), max(.5, len(ink)/4)
            key = assets.add(Image.new("RGBA", (max(1, round(width*8)), round(thickness*8)), (0, 0, 0, 255)))
            found.append({
                "x0_pt": round(x0, 2), "x1_pt": round(x1, 2), "y_pt": (sum(ink)/len(ink)+.5)/4,
                "visible_thickness_pt_approx": thickness, "prepared_asset_key": key,
                "prepared_asset_bbox_width_height_pt": [width, thickness],
            })
    return found


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--pages", type=lambda value: [int(page) for page in value.split(",")])
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--evidence-v02", action="store_true")
    mode.add_argument("--layout-evidence-only", action="store_true")
    parser.add_argument("--local-form", action="store_true")
    args = parser.parse_args()
    if args.source.stat().st_size > MAX_BYTES:
        raise ValueError("Source PDF exceeds the import size limit")
    with args.source.open("rb") as source:
        if not source.read(8).startswith(b"%PDF-"):
            raise ValueError("Import requires a PDF")
    args.output = args.output.resolve()
    args.output.mkdir(mode=0o700, parents=True, exist_ok=False)
    try:
        with tempfile.TemporaryDirectory() as temp:
            selected = args.output / "selected.pdf"
            pages, count = selected_pdf(args.source.resolve(), args.pages, selected, Path(temp))
            assets = Assets(args.output)
            common = None
            if args.evidence_v02 or args.layout_evidence_only:
                from evidence_v02 import EvidenceDocument
                digest = hashlib.sha256()
                with args.source.open("rb") as source:
                    for chunk in iter(lambda: source.read(1024 * 1024), b""):
                        digest.update(chunk)
                common = EvidenceDocument(digest.hexdigest(),
                                          Assets(args.output, prefix="ocr-asset"),
                                          Assets(args.output, prefix="pdf-asset"))
            evidence = evidence_for(selected, pages, assets, Path(temp), common,
                                    layout_only=args.layout_evidence_only, local_form=args.local_form)
            if common is not None:
                with (args.output / "evidence-v02.json").open("w", encoding="utf8") as file:
                    json.dump(common.as_dict(), file, ensure_ascii=False)
        metadata = {"sourcePageCount": count, "selectedPages": pages, "assets": list(assets.files.values())}
        if not args.layout_evidence_only or args.local_form:
            metadata["evidence"] = evidence
        if common is not None:
            metadata["evidenceV02"] = {"version": "0.2", "file": "evidence-v02.json", "warnings": common.warnings}
        (args.output / "prepared.json").write_text(json.dumps(metadata, ensure_ascii=False), encoding="utf8")
    except Exception:
        for staged in args.output.iterdir():
            staged.unlink()
        args.output.rmdir()
        raise


if __name__ == "__main__":
    main()
