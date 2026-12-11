from copy import deepcopy
from math import isfinite


# Coordinates in a signature are fractions of a sheet. A raster stroke can
# blur or split, but the consistent long dividers of a form should still agree.
_AXIS_TOLERANCE = 0.007
_END_TOLERANCE = 0.035
_MERGE_AXIS = 0.0025
_MERGE_GAP = 0.02
_MIN_MATCH = 0.78
_HORIZONTAL_LENGTH = 0.16
_VERTICAL_LENGTH = 0.055
_MAJOR_HORIZONTAL = 0.62
_MAJOR_VERTICAL = 0.20


def _signature(rules, axis_size, segment_size, minimum):
    """Keep each structural rule as (axis, start, end), normalised by paper size."""
    pieces = []
    for axis, start, end in rules:
        axis, start, end = axis / axis_size, start / segment_size, end / segment_size
        if not all(isfinite(v) for v in (axis, start, end)):
            continue
        if 0 <= axis <= 1 and end > start:
            pieces.append((axis, max(0.0, start), min(1.0, end)))

    # Join nearby pieces before the length cutoff. This keeps a long rule that
    # was split by a small scan artefact from being mistaken for two dividers.
    merged = []
    for axis, start, end in sorted(pieces):
        for index, (other_axis, other_start, other_end) in enumerate(merged):
            if (abs(axis - other_axis) <= _MERGE_AXIS
                    and max(start, other_start) <= min(end, other_end) + _MERGE_GAP):
                merged[index] = (other_axis, min(start, other_start), max(end, other_end))
                break
        else:
            merged.append((axis, start, end))
    return sorted(rule for rule in merged if rule[2] - rule[1] >= minimum)


def _page_signature(page):
    width, height = page["sizePt"]
    if not all(isfinite(v) and v > 0 for v in (width, height)):
        raise ValueError("Scanned page must have positive finite dimensions")
    horizontal = _signature(
        ((y, x0, x1) for x0, y, x1, _ in page["horizontal"]),
        height, width, _HORIZONTAL_LENGTH,
    )
    vertical = _signature(
        ((x, y0, y1) for x, y0, y1, _ in page["vertical"]),
        width, height, _VERTICAL_LENGTH,
    )
    return horizontal, vertical


def _rule_agreement(left, right, major_length):
    if not left or not right:
        return not left and not right

    candidates = []
    for i, (a, start, end) in enumerate(left):
        for j, (b, other_start, other_end) in enumerate(right):
            axis = abs(a - b)
            start_gap = abs(start - other_start)
            end_gap = abs(end - other_end)
            if (axis > _AXIS_TOLERANCE or start_gap > _END_TOLERANCE
                    or end_gap > _END_TOLERANCE):
                continue
            overlap = min(end, other_end) - max(start, other_start)
            if overlap >= 0.8 * max(end - start, other_end - other_start):
                candidates.append((axis * 3 + start_gap + end_gap, i, j))

    paired_left = set()
    paired_right = set()
    for _, i, j in sorted(candidates):
        if i in paired_left or j in paired_right:
            continue
        paired_left.add(i)
        paired_right.add(j)
    # A missing long grid edge can change a form's structure even when the
    # other dividers align. Permit minor contour loss, not a missing major rule.
    for rules, used in ((left, paired_left), (right, paired_right)):
        if any(end - start >= major_length and i not in used
               for i, (_, start, end) in enumerate(rules)):
            return False
    return len(paired_left) >= _MIN_MATCH * max(len(left), len(right))


def _same_layout(first, second):
    a, (ah, av) = first
    b, (bh, bv) = second
    if any(abs(x - y) > max(x, y) * 0.015 for x, y in zip(a["sizePt"], b["sizePt"])):
        return False
    # A blank or lightly ruled scan has too little evidence to combine it
    # with another page automatically.
    anchored = all((len(h) >= 3 and len(v) >= 2) or
                   sum(end - start >= _MAJOR_HORIZONTAL for _, start, end in h) >= 5
                   for h, v in ((ah, av), (bh, bv)))
    return (anchored and _rule_agreement(ah, bh, _MAJOR_HORIZONTAL)
            and _rule_agreement(av, bv, _MAJOR_VERTICAL))


def _regions(size, horizontal):
    width, height = size
    boundaries = [0]
    for y, start, end in horizontal:
        # Regions are bounded by nearly page-wide separators, not short lines
        # inside cells. Only expose them when there is useful band evidence.
        if end - start >= 0.75 and y - boundaries[-1] > 0.02 and y < 0.98:
            boundaries.append(y)
    if len(boundaries) == 1:
        return []
    boundaries.append(1)
    return [
        {"id": f"region-{index}", "boundsPt": [0, top * height, width, bottom * height]}
        for index, (top, bottom) in enumerate(zip(boundaries, boundaries[1:]), 1)
    ]


def _region_assignments(page, regions, representative_height):
    assignment = {region["id"]: [] for region in regions}
    unassigned = []
    for index, line in enumerate(page["lines"]):
        box = line.get("boxPt")
        if not isinstance(box, (list, tuple)) or len(box) != 4:
            unassigned.append(index)
            continue
        center = (box[1] + box[3]) / 2 * representative_height / page["sizePt"][1]
        for region in regions:
            _, top, _, bottom = region["boundsPt"]
            if top <= center < bottom:
                assignment[region["id"]].append(index)
                break
        else:
            unassigned.append(index)
    return {"lineIndicesByRegion": assignment, "unassignedLineIndices": unassigned}


def group_scanned_pages(observations):
    """Group repeated form geometry without coalescing the page records."""
    grouped = []
    ordered = []
    visited = set()
    for page in observations:
        page_number = page["originalPage"]
        if type(page_number) is not int or page_number <= 0 or page_number in visited:
            raise ValueError("Scanned page identifiers must be positive and unique")
        visited.add(page_number)
        candidate = (page, _page_signature(page))
        for group_index, members in enumerate(grouped):
            if all(_same_layout(candidate, member) for member in members):
                members.append(candidate)
                break
        else:
            group_index = len(grouped)
            grouped.append([candidate])
        ordered.append((page, group_index))

    groups = []
    for index, members in enumerate(grouped, 1):
        representative, (horizontal, _) = members[0]
        size = list(representative["sizePt"])
        groups.append({
            "layoutId": f"layout-{index}",
            "representativePage": representative["originalPage"],
            "sourcePages": [page["originalPage"] for page, _ in members],
            "sizePt": size,
            "horizontal": deepcopy(representative["horizontal"]),
            "vertical": deepcopy(representative["vertical"]),
            "regions": _regions(size, horizontal),
        })

    occurrences = []
    for page, group_index in ordered:
        group = groups[group_index]
        # Keep the OCR text, confidence, detected page counter and any other
        # page-specific observations in their original order and units.
        occurrence = {key: deepcopy(value) for key, value in page.items()
                      if key not in ("horizontal", "vertical")}
        occurrence["layoutId"] = group["layoutId"]
        occurrence["regionData"] = _region_assignments(page, group["regions"], group["sizePt"][1])
        occurrences.append(occurrence)
    return {"groups": groups, "occurrences": occurrences}
