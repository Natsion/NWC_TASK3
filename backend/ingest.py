"""Lossless CSV inspection and mapping. Normalization happens after staging."""

import csv
import io
import re

import pandas as pd

MAX_BYTES = 10 * 1024 * 1024
MAX_ROWS = 20_000
MAX_COLUMNS = 128

# Prefer the canonical header, then the first recognized alias. The user can
# change this during preview. Unselected columns survive in both raw and extras.
ALIASES = {
    "id": ("property_id", "property_number"),
    "source": ("data_source", "listing_source", "record_source", "provider"),
    "source_record_id": ("record_id", "source_id", "listing_id", "external_id", "mls_id"),
    "address": ("property_address", "street_address", "address_line_1", "address_1", "street"),
    "city": ("property_city", "city_name", "town", "municipality"),
    "state": ("property_state", "state_code", "state_abbreviation"),
    "zip_code": ("zip", "postal_code", "property_zip", "property_zip_code", "postcode"),
    "price": ("list_price", "listing_price", "asking_price", "price_usd", "current_price"),
    "estimated_value": (
        "arv",
        "arv_estimate",
        "estimated_arv",
        "estimated_value_arv",
        "after_repair_value",
    ),
    "repair_estimate": ("repair_cost", "estimated_repairs", "repairs", "estimated_repair_cost"),
    "beds": ("bedrooms", "bedroom_count", "num_bedrooms", "number_of_bedrooms", "br"),
    "baths": ("bathrooms", "bathroom_count", "num_bathrooms", "number_of_bathrooms", "ba"),
    "square_feet": ("sqft", "square_footage", "living_sqft", "living_area", "building_sqft"),
    "property_type": ("listing_type", "home_type", "property_class"),
    "listing_date": ("listed_date", "date_listed", "list_date", "listed_on", "listed_at"),
    "last_updated": ("updated_at", "update_date", "last_modified", "modified_at"),
}
FIELDS = list(ALIASES)


def _key(name: str) -> str:
    return re.sub(r"[^a-z0-9]", "", name.casefold())


def _suggest(headers: list[str]) -> dict[str, str]:
    by_key = {}
    for header in headers:
        by_key.setdefault(_key(header), header)
    selected = {}
    for field, aliases in ALIASES.items():
        for name in (field, *aliases):
            if _key(name) in by_key:
                selected[field] = by_key[_key(name)]
                break
    return selected


def _read(content: bytes, filename: str, limit: int | None = None) -> tuple[pd.DataFrame, int]:
    if not filename or not filename.lower().endswith(".csv"):
        raise ValueError("Choose a file with the .csv extension.")
    if len(content) > MAX_BYTES:
        raise ValueError("This file exceeds the 10 MiB upload limit.")
    try:
        text = content.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise ValueError("Save the CSV as UTF-8 and try again.") from exc
    if "\0" in text:
        raise ValueError("The file contains null bytes. Save it as a UTF-8 CSV.")

    # Pandas can fill short rows and interpret extra cells as an index. Verify
    # every row first, including rows beyond the preview and quoted newlines.
    stream = io.StringIO(text, newline="")
    reader = csv.reader(stream, strict=True)
    try:
        headers = next(reader, [])
        if not headers or any(not name.strip() for name in headers):
            raise ValueError("Provide a header row with a name for every column.")
        if len(headers) > MAX_COLUMNS:
            raise ValueError(f"Choose a CSV with at most {MAX_COLUMNS} columns.")
        if len({name.strip().casefold() for name in headers}) != len(headers):
            raise ValueError("Duplicate column names detected. Use unique headers.")
        count = 0
        for row in reader:
            if len(row) != len(headers):
                raise ValueError(
                    f"CSV line {reader.line_num} has {len(row)} fields, expected {len(headers)}. "
                    "Check for blank lines or unquoted commas."
                )
            count += 1
            if count > MAX_ROWS:
                raise ValueError(f"Choose a CSV with at most {MAX_ROWS:,} records.")
    except csv.Error as exc:
        raise ValueError(f"Malformed CSV at line {reader.line_num}. {exc}") from exc
    if not count:
        raise ValueError("The CSV has headers but no records.")

    stream.seek(0)
    # Keep literal NA, null, empty strings, leading zeroes, and source spacing.
    frame = pd.read_csv(
        stream,
        dtype=str,
        na_filter=False,
        skip_blank_lines=False,
        nrows=limit,
        header=0,
        names=headers,
        index_col=False,
    )
    if len(frame) != (count if limit is None else min(count, limit)):
        raise ValueError("CSV record count changed while reading. Check line endings and quoting.")
    return frame, count


def inspect_csv(content: bytes, filename: str) -> dict:
    frame, count = _read(content, filename, limit=10)
    headers = frame.columns.tolist()
    return {
        "headers": headers,
        "preview": frame.to_dict(orient="records"),
        "count": count,
        "mapping": _suggest(headers),
        "fields": FIELDS.copy(),
    }


def parse_csv(
    content: bytes,
    filename: str,
    mapping: dict[str, str] | None = None,
    source: str | None = None,
) -> list[tuple[dict, dict]]:
    if mapping is not None and (
        not isinstance(mapping, dict) or any(not isinstance(column, str) for column in mapping.values())
    ):
        raise ValueError("Use a mapping of property fields to CSV column names.")
    frame, _ = _read(content, filename)
    headers = frame.columns.tolist()
    selected = (
        _suggest(headers)
        if mapping is None
        else {field: column for field, column in mapping.items() if column}
    )
    if not selected.get("address"):
        raise ValueError("Map a column to Address before importing.")
    for field, column in selected.items():
        if field not in ALIASES:
            raise ValueError(f"Unknown property field '{field}'.")
        if column not in headers:
            raise ValueError(f"Mapped column '{column}' is missing from the CSV.")
    used = set(selected.values())
    if len(used) != len(selected):
        raise ValueError("Map each CSV column to only one property field.")
    extra_columns = [name for name in headers if name not in used]
    fallback = (source or "").strip() or "Unknown"
    rows = []
    for raw in frame.to_dict(orient="records"):
        data = {field: raw[column] for field, column in selected.items()}
        if not data.get("source", "").strip():
            data["source"] = fallback
        data["extras"] = {name: raw[name] for name in extra_columns}
        rows.append((raw, data))
    return rows
