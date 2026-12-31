"""Deterministic cleanup and review rules. None of these functions performs I/O."""

from __future__ import annotations

import re
from collections import Counter, defaultdict
from datetime import date, datetime
from decimal import Decimal
from statistics import median

RULES_CONFIG = {
    "city_aliases": {"ft worth": "Fort Worth", "kansas cty": "Kansas City"},
    "price_min": 25_000,
    "price_max": 2_500_000,
    "square_feet_min": 350,
    "square_feet_max": 10_000,
    "price_per_sqft_min": 10,
    "price_per_sqft_max": 2_000,
    "beds_max": 8,
    "baths_max": 8,
    "room_count_limit": 100,
    "min_comparables": 8,
    "mad_multiplier": 6,
    "relative_floor": 0.75,
}

SUFFIXES = {
    "st": "Street",
    "ave": "Avenue",
    "av": "Avenue",
    "blvd": "Boulevard",
    "rd": "Road",
    "ln": "Lane",
    "ct": "Court",
    "dr": "Drive",
    "pl": "Place",
    "pkwy": "Parkway",
    "ter": "Terrace",
    "cir": "Circle",
    "hwy": "Highway",
    "trl": "Trail",
    "sq": "Square",
    "way": "Way",
}
_DIRECTIONS = {"n", "s", "e", "w", "ne", "nw", "se", "sw"}
_UNITS = {
    "apt": "Apt",
    "apartment": "Apt",
    "ste": "Suite",
    "suite": "Suite",
    "unit": "Unit",
    "floor": "Floor",
    "fl": "Floor",
    "bldg": "Building",
}
_SOURCES = {
    "county records": "County Records",
    "county": "County Records",
    "county record": "County Records",
    "partner feed": "Partner Feed",
    "partner feeds": "Partner Feed",
    "verified partner feed": "Partner Feed",
    "agent spreadsheet": "Agent Spreadsheet",
    "agent spreadsheets": "Agent Spreadsheet",
    "agent listing": "Agent Spreadsheet",
    "legacy": "Legacy System",
    "legacy system": "Legacy System",
    "manual entry": "Manual Entry",
}
_STATES = {
    "Alabama": "AL",
    "Alaska": "AK",
    "Arizona": "AZ",
    "Arkansas": "AR",
    "California": "CA",
    "Colorado": "CO",
    "Connecticut": "CT",
    "Delaware": "DE",
    "Florida": "FL",
    "Georgia": "GA",
    "Hawaii": "HI",
    "Idaho": "ID",
    "Illinois": "IL",
    "Indiana": "IN",
    "Iowa": "IA",
    "Kansas": "KS",
    "Kentucky": "KY",
    "Louisiana": "LA",
    "Maine": "ME",
    "Maryland": "MD",
    "Massachusetts": "MA",
    "Michigan": "MI",
    "Minnesota": "MN",
    "Mississippi": "MS",
    "Missouri": "MO",
    "Montana": "MT",
    "Nebraska": "NE",
    "Nevada": "NV",
    "New Hampshire": "NH",
    "New Jersey": "NJ",
    "New Mexico": "NM",
    "New York": "NY",
    "North Carolina": "NC",
    "North Dakota": "ND",
    "Ohio": "OH",
    "Oklahoma": "OK",
    "Oregon": "OR",
    "Pennsylvania": "PA",
    "Rhode Island": "RI",
    "South Carolina": "SC",
    "South Dakota": "SD",
    "Tennessee": "TN",
    "Texas": "TX",
    "Utah": "UT",
    "Vermont": "VT",
    "Virginia": "VA",
    "Washington": "WA",
    "West Virginia": "WV",
    "Wisconsin": "WI",
    "Wyoming": "WY",
    "District Of Columbia": "DC",
    "Puerto Rico": "PR",
}
_STATE_CODES = set(_STATES.values()) | {"AS", "FM", "GU", "MH", "MP", "PW", "VI", "AA", "AE", "AP"}

MONEY = ("price", "estimated_value", "repair_estimate")
NUMERIC = (*MONEY, "beds", "baths", "square_feet")
DATES = ("listing_date", "last_updated")
REQUIRED = ("address", "city", "state", "zip_code", "price")
OPTIONAL = ("beds", "baths", "square_feet", "estimated_value", "repair_estimate", "listing_date")
_MISSING = {"", "-", "n/a", "na", "null", "unknown", "none", "nan", "?"}


def _address(text: str) -> str:
    # Keep punctuation in house numbers, including hyphens, fractions and decimals.
    text = re.sub(r"(?<=[a-zA-Z])\.(?=\s|$|,)", "", text.replace(",", " "))
    text = re.sub(r"\s*#\s*", " #", text).strip()
    words = text.split()
    result = []
    unit = False
    for i, word in enumerate(words):
        key = word.lower()
        following = words[i + 1].lower() if i + 1 < len(words) else ""
        if i == 0 and word[0].isdigit():
            result.append(word)
        elif i >= 2 and key in _UNITS:
            result.append(_UNITS[key])
            unit = True
        elif unit or key.startswith("#"):
            result.append(word.upper())
        elif key in _DIRECTIONS:
            result.append(key.upper())
        elif (
            i > 0
            and key in SUFFIXES
            and (
                not following
                or following in _UNITS
                or following in _DIRECTIONS
                or following.startswith("#")
            )
        ):
            result.append(SUFFIXES[key])
        elif re.fullmatch(r"\d+(st|nd|rd|th)", key):
            result.append(key)
        else:
            result.append(_name(word))
    return " ".join(result)


def _name(text: str) -> str:
    # Preserve internal capitals in names such as McKinney.
    return " ".join(
        word if re.fullmatch(r"(Mc|Mac|La|De|Le)[A-Z][a-z]+", word) else word.title()
        for word in text.split()
    )


def _number(text: str, field: str) -> int | float | str:
    """Only parse complete numbers with unambiguous thousands groups and units."""
    raw = text
    if field == "square_feet":
        text = re.sub(r"\s*(?:sq\.?\s*ft\.?|square feet|ft²)$", "", text, flags=re.IGNORECASE)
    negative = text.startswith("(") and text.endswith(")")
    if negative:
        text = text[1:-1].strip()
    if field in MONEY:
        text = re.sub(r"^([+-]?)\s*\$\s*", r"\1", text)
    if negative and text.startswith(("+", "-")):
        return raw
    if len(text) > 64 or not re.fullmatch(
        r"[+-]?(?:(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]{1,3}(?: [0-9]{3})+|[0-9]+)(?:\.[0-9]+)?|\.[0-9]+)",
        text,
    ):
        return raw
    value = Decimal(text.replace(",", "").replace(" ", ""))
    if negative:
        value = value.copy_negate()
    # Avoid exporting a rounded replacement for values outside JSON number precision.
    if abs(value) > 2**53 - 1:
        return raw
    if value == value.to_integral_value():
        return int(value)
    parsed = float(value)
    return parsed if Decimal(str(parsed)) == value else raw


def _dates(text: str) -> list[str]:
    """All valid ISO readings. More than one reading requires review."""
    numeric = re.fullmatch(r"([0-9]{1,4})([-/.])([0-9]{1,2})\2([0-9]{1,4})", text)
    if numeric:
        left, _, middle, right = numeric.groups()
        a, b, c = int(left), int(middle), int(right)
        if len(left) == 4 and len(right) <= 2:
            options = [(a, b, c)]
        elif len(right) == 4 and len(left) <= 2:
            options = [(c, a, b), (c, b, a)]
        else:
            return []
        readings = []
        for values in options:
            try:
                reading = date(*values).isoformat()
            except ValueError:
                continue
            if reading not in readings:
                readings.append(reading)
        return readings
    if re.match(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}[ T]", text):
        try:
            return [datetime.fromisoformat(text).isoformat()]
        except ValueError:
            return []
    named = text.replace(",", "").replace("-", " ")
    for pattern in ("%B %d %Y", "%b %d %Y", "%d %B %Y", "%d %b %Y"):
        try:
            return [datetime.strptime(named, pattern).date().isoformat()]
        except ValueError:
            continue
    return []


def _clean(field: str, raw):
    text = " ".join(str(raw).split())
    if raw is None or text.casefold() in _MISSING:
        if field == "source":
            return "Unknown", "Marked the source as unknown."
        return None, "Standardized a missing value without filling it in."
    if field == "address":
        return _address(
            text
        ), "Standardized street capitalization, punctuation, spacing and abbreviations."
    if field == "city":
        alias = RULES_CONFIG["city_aliases"].get(text.lower().replace(".", ""))
        if alias:
            return alias, "Applied a reviewed city alias."
        return _name(text), "Standardized city capitalization and spacing."
    if field == "state":
        return _STATES.get(text.title(), text.upper().replace(".", "")), "Standardized state code."
    if field == "source":
        key = re.sub(r"[\s_-]+", " ", text.lower())
        return _SOURCES.get(key, text), "Standardized the source label."
    if field == "zip_code":
        compact = text.replace(" ", "")
        if re.fullmatch(r"[0-9]{5}(?:-?[0-9]{4})?", compact):
            return compact[
                :5
            ], "Kept the five-digit ZIP. The full input is available in the source record."
        return text, "Trimmed whitespace without guessing the ZIP."
    if field in NUMERIC:
        # During an edit, a previously parsed small decimal may have a Python
        # representation such as 1e-06. Rechecking it must preserve its value.
        if isinstance(raw, float):
            text = format(Decimal(str(raw)), "f")
        number = _number(text, field)
        if not isinstance(number, str):
            return number, "Parsed a numeric value and removed display formatting."
    if field in DATES:
        readings = _dates(text)
        if len(readings) == 1:
            return readings[0], "Converted an unambiguous date to ISO 8601."
    return text, "Standardized whitespace."


def normalize(data: dict) -> tuple[dict, list[dict]]:
    """Return a fresh canonical row and one audit change per reformatted field."""
    cleaned = data.copy()
    changes = []
    for field in (*REQUIRED, *OPTIONAL, "last_updated", "source", "property_type"):
        if field not in data:
            continue
        old = data[field]
        new, reason = _clean(field, old)
        cleaned[field] = new
        # Parsing a plain digit string as a number does not change its representation.
        if ("" if old is None else str(old)) != ("" if new is None else str(new)):
            changes.append(
                {
                    "field": field,
                    "old_value": old,
                    "new_value": new,
                    "reason": reason,
                    "rule_id": f"normalize.{field}",
                }
            )
    return cleaned, changes


def _place(row: dict) -> str:
    return f"{row.get('city')}|{row.get('state')}"


def _valid_zip(value) -> bool:
    return bool(re.fullmatch(r"[0-9]{5}", str(value))) and value != "00000"


def build_stats(rows: list[dict]) -> dict:
    """Profile the incoming batch once. Keep evidence local to this dataset."""
    prices = defaultdict(list)
    locations = defaultdict(Counter)
    for row in rows:
        if not row.get("city") or row.get("state") not in _STATE_CODES:
            continue
        price = row.get("price")
        if isinstance(price, (int, float)) and price > 0:
            prices[_place(row)].append(price)
        if _valid_zip(row.get("zip_code")):
            locations[row["zip_code"]][_place(row)] += 1
    comparables = {}
    for place, values in prices.items():
        if len(values) >= RULES_CONFIG["min_comparables"]:
            mid = median(values)
            mad = median(abs(v - mid) for v in values)
            comparables[place] = {"count": len(values), "median": mid, "mad": mad}
    # A strong pattern can prompt a check but cannot establish a correct address.
    zip_modes = {}
    for code, counts in locations.items():
        place, count = counts.most_common(1)[0]
        if count >= 4 and count >= 0.8 * sum(counts.values()):
            zip_modes[code] = place
    return {"prices": comparables, "zip_modes": zip_modes}


def _issue(row, rule, field, category, severity, review_type, explanation, penalty, suggestion=None):
    return {
        "rule_id": rule,
        "field": field,
        "original_value": row.get(field),
        "category": category,
        "severity": severity,
        "review_type": review_type,
        "explanation": explanation,
        "suggested_value": suggestion,
        "auto_allowed": False,
        "penalty": penalty,
    }


def _missing(row, stats):
    for field in (*REQUIRED, *OPTIONAL):
        required = field in REQUIRED
        if (not required and field not in row) or row.get(field) not in ("", None):
            continue
        if field == "address":
            yield _issue(
                row,
                "missing.address",
                field,
                "invalid",
                "critical",
                "Invalid values",
                "No street address was supplied. Restore it to identify the property.",
                15,
            )
            continue
        name = {"zip_code": "ZIP code", "estimated_value": "estimated value (ARV)"}.get(
            field, field.replace("_", " ")
        )
        yield _issue(
            row,
            f"missing.{field}",
            field,
            "incomplete",
            "warning" if required else "info",
            "Missing information",
            f"The {name} is missing. Check the source before filling this field.",
            15 if required else 5,
        )


def _identity(row, stats):
    address = row.get("address")
    if address and not any(char.isalpha() for char in address):
        yield _issue(
            row,
            "invalid.address",
            "address",
            "invalid",
            "critical",
            "Invalid values",
            "The address lacks a street name. Verify the property identity.",
            30,
        )
    elif address and not any(char.isdigit() for char in address):
        yield _issue(
            row,
            "uncertain.address",
            "address",
            "suspicious",
            "warning",
            "Invalid values",
            "No house number was found. Confirm the full address.",
            10,
        )
    city, state, code = row.get("city"), row.get("state"), row.get("zip_code")
    uncertain_city = city and (
        not any(c.isalpha() for c in city)
        or any(not c.isalpha() and c not in " .'’-" for c in city)
        or " or " in city.lower()
    )
    if uncertain_city:
        yield _issue(
            row,
            "uncertain.city",
            "city",
            "suspicious",
            "warning",
            "Uncertain city or ZIP",
            "The city name is unclear. Confirm one city from the source address.",
            10,
        )
    if state and state not in _STATE_CODES:
        yield _issue(
            row,
            "uncertain.state",
            "state",
            "suspicious",
            "warning",
            "Uncertain city or ZIP",
            "This is not a recognized US state or territory code. Check the source address.",
            10,
        )
    if code and not _valid_zip(code):
        yield _issue(
            row,
            "invalid.zip_code",
            "zip_code",
            "invalid",
            "warning",
            "Uncertain city or ZIP",
            "Expected a five-digit ZIP or ZIP+4. Verify the address before correcting it.",
            10,
        )
    elif code and city and not uncertain_city and state in _STATE_CODES:
        expected = stats.get("zip_modes", {}).get(code)
        if expected and expected != _place(row):
            location = expected.replace("|", ", ")
            yield _issue(
                row,
                "conflict.zip_code",
                "zip_code",
                "suspicious",
                "warning",
                "Uncertain city or ZIP",
                f"Most rows with ZIP {code} list {location}. A ZIP can span cities. "
                "Verify the address before making a change.",
                10,
            )


def _numeric(row, stats):
    for field in NUMERIC:
        value = row.get(field)
        if value in ("", None):
            continue
        if not isinstance(value, (int, float)):
            why = "The input is not a safely parseable number. Verify the units and separators."
        elif field in ("price", "square_feet", "estimated_value") and value <= 0:
            why = "This field requires a value greater than zero."
        elif value < 0:
            why = "Negative values are invalid for this field."
        elif field == "beds" and not float(value).is_integer():
            why = "Bedroom counts must be whole numbers."
        elif field in ("beds", "baths") and value > RULES_CONFIG["room_count_limit"]:
            why = "This count exceeds the configured residential property limit."
        else:
            continue
        yield _issue(row, f"invalid.{field}", field, "invalid", "critical", "Invalid values", why, 30)


def _date_checks(row, stats):
    for field in DATES:
        value = row.get(field)
        if not value:
            continue
        readings = _dates(value)
        if not readings:
            yield _issue(
                row,
                f"invalid.{field}",
                field,
                "invalid",
                "critical",
                "Invalid values",
                "This is not a recognized calendar date. Confirm the date in YYYY-MM-DD format.",
                30,
            )
        elif len(readings) > 1:
            yield _issue(
                row,
                f"ambiguous.{field}",
                field,
                "suspicious",
                "warning",
                "Ambiguous date",
                f"Month first gives {readings[0]}. Day first gives {readings[1]}. "
                "Approve the first option only if the source uses month first.",
                10,
                readings[0],
            )


def _outliers(row, stats):
    config = RULES_CONFIG
    for field in ("beds", "baths"):
        value = row.get(field)
        if field == "beds" and isinstance(value, float) and not value.is_integer():
            continue
        if (
            isinstance(value, (float, int))
            and config[f"{field}_max"] < value <= config["room_count_limit"]
        ):
            yield _issue(
                row,
                f"outlier.{field}",
                field,
                "suspicious",
                "warning",
                "Unusual room count",
                f"This property has more than {config[field + '_max']} {field}. Verify the count.",
                10,
            )

    price, size = row.get("price"), row.get("square_feet")
    unusual = False
    for field, value, kind, unit in (
        ("price", price, "Suspicious price", "USD"),
        ("square_feet", size, "Suspicious square footage", "sq ft"),
    ):
        low, high = config[f"{field}_min"], config[f"{field}_max"]
        if isinstance(value, (float, int)) and value > 0 and not low <= value <= high:
            yield _issue(
                row,
                f"outlier.{field}",
                field,
                "suspicious",
                "warning",
                kind,
                f"Outside the review range of {low:,}–{high:,} {unit}. "
                "Verify the value against the listing.",
                10,
            )
            unusual = True

    # Avoid multiple penalties for the same extreme price or floor area.
    if unusual or not isinstance(price, (float, int)) or price <= 0:
        return
    group = stats.get("prices", {}).get(_place(row))
    if group:
        mid, mad = group["median"], group["mad"]
        spread = max(config["mad_multiplier"] * 1.4826 * mad, config["relative_floor"] * mid)
        if abs(price - mid) > spread:
            yield _issue(
                row,
                "outlier.local_price",
                "price",
                "suspicious",
                "warning",
                "Suspicious price",
                f"The median price of {group['count']} rows in this city is ${mid:,.0f}. "
                f"The listing differs by more than the review limit of ${spread:,.0f}.",
                10,
            )
            return
    if isinstance(size, (float, int)) and size > 0:
        ratio = price / size
        low, high = config["price_per_sqft_min"], config["price_per_sqft_max"]
        if not low <= ratio <= high:
            yield _issue(
                row,
                "outlier.price_per_sqft",
                "price",
                "suspicious",
                "warning",
                "Suspicious price",
                f"${ratio:,.2f} per square foot is outside the ${low:,}–${high:,} range. "
                "Check the price and floor area.",
                10,
            )


RULES = (_missing, _identity, _numeric, _date_checks, _outliers)


def validate(data: dict, stats: dict | None = None) -> list[dict]:
    """Run the registered checks on one normalized record."""
    return [issue for rule in RULES for issue in rule(data, stats or {})]


def score(issues: list[dict], duplicate: bool = False, formatting: int = 0) -> int:
    """Pass only unresolved issues. Charge the highest penalty per affected field."""
    penalties = {}
    for issue in issues:
        key = issue["field"]
        penalties[key] = max(penalties.get(key, 0), issue["penalty"])
    if duplicate:
        penalties["duplicate"] = 15
    return max(0, 100 - sum(penalties.values()) - min(10, max(0, formatting) * 2))
