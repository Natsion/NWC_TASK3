"""Candidate generation, explainable scoring, and non-binding merge suggestions."""

import re
from collections import defaultdict
from dataclasses import dataclass
from datetime import UTC, datetime
from math import isclose, isfinite

from rapidfuzz import fuzz

from .engine import SUFFIXES

# One point from the street weight rewards two traceable source labels.
WEIGHTS = {
    "House number": 25,
    "Street": 29,
    "City": 15,
    "State": 10,
    "ZIP": 10,
    "Square footage": 5,
    "Beds and baths": 5,
    "Source": 1,
}
MATCH_RULES = {
    "very_high": 95,
    "high": 85,
    "possible": 70,
    "min_street_similarity": 85,
    "max_fuzzy_street_credit": 0.45,
    "max_relative_difference": 0.05,
    "price_age_days": 90,
    "property_age_days": 365,
}
_PROPERTY_ORDER = [
    "County Records",
    "Partner Feed",
    "Legacy System",
    "Agent Spreadsheet",
    "Manual Entry",
]
SOURCE_PRIORITIES = {
    "Property identity": _PROPERTY_ORDER,
    "Property characteristics": _PROPERTY_ORDER.copy(),
    "Current asking price": [
        "Partner Feed",
        "Agent Spreadsheet",
        "Manual Entry",
        "Legacy System",
        "County Records",
    ],
}
_IDENTITY = {"address", "city", "state", "zip_code"}
_CHARACTERISTICS = {"property_type", "beds", "baths", "square_feet", "lot_sqft", "year_built"}
_METADATA = {"id", "source", "source_record_id", "raw_record", "record_status", "extras", "_mixed"}
_DIRECTIONS = {
    "north": "n",
    "south": "s",
    "east": "e",
    "west": "w",
    "northeast": "ne",
    "northwest": "nw",
    "southeast": "se",
    "southwest": "sw",
}
_DIRECTIONS.update({v: v for v in _DIRECTIONS.values()})
_SUFFIXES = {**SUFFIXES, **{v.casefold(): v for v in SUFFIXES.values()}}
_NUMBER = re.compile(r"([0-9]+[a-z]?(?:[-/.][0-9]+[a-z]?)*(?:\s+[0-9]+/[0-9]+)?)\s+(.+)")
_UNIT = re.compile(
    r"(?:\s+(apt|apartment|unit|suite|ste|fl|floor|building|bldg)\b\s*#?\s*|\s*#\s*)([\w-]+)$"
)
_UNIT_TYPES = {"bldg": "building", "building": "building", "floor": "floor", "fl": "floor"}
_MAX_MATCHES = 25_000


def _text(value) -> str:
    return " ".join(str(value or "").casefold().split())


def _zip(value) -> str:
    code = _text(value)
    if code[:5] == "00000":
        return ""
    return code[:5] if re.fullmatch(r"[0-9]{5}(?:-[0-9]{4})?", code) else ""


def _number(value) -> float | None:
    try:
        value = float(value)
        if isfinite(value) and value >= 0:
            return value
    except (TypeError, ValueError, OverflowError):
        pass
    return None


@dataclass(frozen=True)
class _Address:
    number: str
    name: str
    prefix: str
    suffix: str
    postfix: str
    units: tuple[tuple[str, str], ...]


def _address(value) -> _Address | None:
    match = _NUMBER.fullmatch(_text(value))
    if not match:
        return None
    number, street = match.groups()
    street = street.replace(".", "").replace(",", " ").strip()
    units = []
    while marker := _UNIT.search(street):
        kind = _UNIT_TYPES.get(marker.group(1), "unit")
        units.append((kind, marker.group(2)))
        street = street[: marker.start()].rstrip()
    words = street.split()
    if not words:
        return None
    postfix = _DIRECTIONS[words.pop()] if len(words) > 1 and words[-1] in _DIRECTIONS else ""
    suffix = _SUFFIXES[words.pop()] if len(words) > 1 and words[-1] in _SUFFIXES else ""
    prefix = _DIRECTIONS[words.pop(0)] if len(words) > 1 and words[0] in _DIRECTIONS else ""
    return _Address(number, " ".join(words), prefix, suffix, postfix, tuple(units))


def _score(a: dict, b: dict, x: _Address, y: _Address, weights: dict) -> dict | None:
    # Blocking already establishes equal house numbers and at least one location signal.
    states = _text(a.get("state")), _text(b.get("state"))
    if all(states) and states[0] != states[1]:
        return None
    if (x.units, x.prefix, x.postfix) != (y.units, y.prefix, y.postfix):
        return None
    if x.suffix and y.suffix and x.suffix != y.suffix:
        return None
    if re.findall(r"\d+", x.name) != re.findall(r"\d+", y.name):
        return None
    similarity = fuzz.ratio(x.name, y.name)
    if similarity < MATCH_RULES["min_street_similarity"]:
        return None
    if x.name != y.name and min(len(x.name), len(y.name)) < 5:
        return None  # A single extra letter can turn Main into Maine.

    evidence = []

    def add(signal, fraction, detail):
        weight = weights[signal]
        evidence.append(
            {
                "signal": signal,
                "weight": weight,
                "points": round(weight * fraction, 2),
                "detail": detail,
            }
        )

    add("House number", 1, f"Both addresses start with {x.number}.")
    if x.name != y.name:
        # Similar spellings alone must never receive exact-address confidence.
        add(
            "Street",
            MATCH_RULES["max_fuzzy_street_credit"] * similarity / 100,
            f"Street names are {similarity:.0f}% similar. Partial credit for a possible typo.",
        )
    elif x.suffix != y.suffix:
        add("Street", 0.8, "Street names agree. One suffix is missing.")
    else:
        add("Street", 1, "Street names agree after standardizing abbreviations.")

    for label, values in [
        ("City", (_text(a.get("city")), _text(b.get("city")))),
        ("State", states),
        ("ZIP", (_zip(a.get("zip_code")), _zip(b.get("zip_code")))),
    ]:
        same = bool(values[0]) and values[0] == values[1]
        detail = "Values agree." if same else "Values differ."
        add(label, int(same), detail if all(values) else "Missing or unusable value.")

    sa, sb = _number(a.get("square_feet")), _number(b.get("square_feet"))
    if sa and sb:
        difference = abs(sa - sb) / max(sa, sb)
        add(
            "Square footage",
            max(0, 1 - difference / 0.2),
            f"Floor areas differ by {difference:.1%}." if difference else "Floor areas agree.",
        )
    else:
        add("Square footage", 0, "Missing or unusable floor area.")
    rooms = 0
    for field in ("beds", "baths"):
        left, right = _number(a.get(field)), _number(b.get(field))
        rooms += int(left is not None and left == right)
    add("Beds and baths", rooms / 2, f"{rooms} of 2 room counts agree.")
    known = all(r.get("source") in _PROPERTY_ORDER for r in (a, b))
    add("Source", int(known), "Both sources are recognized." if known else "Unrecognized source.")

    score = round(sum(item["points"] for item in evidence), 2)
    if score < MATCH_RULES["possible"]:
        return None
    level = "Possible"
    if score >= MATCH_RULES["very_high"]:
        level = "Very high"
    elif score >= MATCH_RULES["high"]:
        level = "High"
    return {"score": score, "level": level, "evidence": evidence}


def find_matches(
    rows: dict[int, dict], new_ids: set[int] | None = None, *, weights: dict[str, float] | None = None
) -> list[dict]:
    """Compare only matching house + city or house + ZIP blocks, once per unordered pair."""
    weights = WEIGHTS if weights is None else weights
    if (
        weights.keys() != WEIGHTS.keys()
        or any(w < 0 for w in weights.values())
        or not isclose(sum(weights.values()), 100)
    ):
        raise ValueError("Match weights must be nonnegative and total 100.")
    blocks = defaultdict(set)
    addresses = {}
    keys = {}
    for key, row in rows.items():
        address = _address(row.get("address"))
        if not address:
            continue
        addresses[key] = address
        location = {"city": _text(row.get("city")), "zip": _zip(row.get("zip_code"))}
        keys[key] = [(address.number, field, value) for field, value in location.items() if value]
        for block in keys[key]:
            blocks[block].add(key)

    selected = addresses.keys() if new_ids is None else addresses.keys() & new_ids
    matches = []
    for key in selected:
        candidates = set().union(*(blocks[block] for block in keys[key]))
        for other in candidates:
            if other <= key and other in selected:
                continue
            a, b = sorted((key, other))
            result = _score(rows[a], rows[b], addresses[a], addresses[b], weights)
            if result is not None:
                if len(matches) >= _MAX_MATCHES:
                    raise ValueError(
                        "More than 25,000 potential pairs. Check repeated addresses and split the file."
                    )
                matches.append({"a": a, "b": b, **result})
    return sorted(matches, key=lambda m: (-m["score"], m["a"], m["b"]))


def _priority(field: str) -> str | None:
    if field in _IDENTITY:
        return "Property identity"
    if field in _CHARACTERISTICS:
        return "Property characteristics"
    if field == "price":
        return "Current asking price"
    return None


def _unreliable(row, field, unsafe, today):
    if row.get("source") not in _PROPERTY_ORDER:
        return "The source is unknown."
    date_field = "last_updated" if row.get("last_updated") else "listing_date"
    age_limit = MATCH_RULES["price_age_days" if field == "price" else "property_age_days"]
    try:
        updated = datetime.fromisoformat(str(row.get(date_field))).date()
    except ValueError:
        return "There is no reliable update or listing date."
    age = (today - updated).days
    if date_field in unsafe or age < 0:
        return "The date needs verification."
    if age > age_limit:
        return f"The source is more than {age_limit} days old."
    return None


def _recommend(field, a, b, unsafe_a, unsafe_b, today):
    """Return a source and reason, or an explicit manual choice when evidence is weak."""
    left, right = a.get(field), b.get(field)
    rows = [
        (side, row, unsafe)
        for side, row, unsafe in (("a", a, unsafe_a), ("b", b, unsafe_b))
        if row.get(field) not in (None, "")
    ]
    if not rows:
        return None, "Neither record contains a value."
    if any(field in unsafe for _, _, unsafe in rows):
        return None, "A validation check flagged this value. Verify it before merging."
    if left == right:
        return "a", "Both records agree."
    if a.get("_mixed") or b.get("_mixed"):
        return None, "A record combines multiple sources. Verify this field’s origin before choosing."
    group = _priority(field)
    if group is None:
        return None, "There is no priority rule for this field. Verify the source directly."
    order = SOURCE_PRIORITIES[group]
    if len(rows) == 2:
        if field not in ("price", "square_feet", "lot_sqft"):
            return None, "The records disagree on a property detail. Confirm it with the source."
        x, y = _number(left), _number(right)
        if not x or not y:
            return None, "Verify both values before comparing them."
        limit = MATCH_RULES["max_relative_difference"]
        if abs(x - y) / min(x, y) > limit:
            return None, f"The values differ by more than {limit:.0%}. Verify the discrepancy."
    for _, row, unsafe in rows:
        reason = _unreliable(row, field, unsafe, today)
        if reason:
            return None, reason
    if len(rows) == 1:
        side, row, _ = rows[0]
        return side, f"{row['source']} supplies the only available value."
    if a["source"] == b["source"]:
        return None, "Both values come from the same source. Verify which one is current."
    side, row, _ = min(rows, key=lambda candidate: order.index(candidate[1]["source"]))
    return side, f"{row['source']} ranks higher for {group.lower()}."


def compare(a: dict, b: dict, unsafe_a: set[str], unsafe_b: set[str]) -> dict:
    """Recommend business fields only. Source identifiers remain attached to original rows."""
    today = datetime.now(UTC).date()
    result = {}
    for field in dict.fromkeys([*a, *b]):
        if field in _METADATA:
            continue
        choice, reason = _recommend(field, a, b, unsafe_a, unsafe_b, today)
        value = {"a": a, "b": b}.get(choice, {}).get(field)
        supplied = any(r.get(field) not in (None, "") for r in (a, b))
        conflict = supplied and (a.get(field) != b.get(field) or choice is None)
        result[field] = {"choice": choice, "value": value, "conflict": conflict, "reason": reason}
    return result
