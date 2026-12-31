import json

import pytest

from backend.engine import RULES_CONFIG, build_stats, normalize, score, validate

BASE = {
    "address": "14 Main Street",
    "city": "Newark",
    "state": "NJ",
    "zip_code": "07102",
    "price": 250000,
}


def clean(**values):
    return normalize({**BASE, **values})[0]


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (" DALLAS", "Dallas"),
        ("dallas", "Dallas"),
        ("DaLlas", "Dallas"),
        ("  ft.  worth ", "Fort Worth"),
        ("Kansas Cty", "Kansas City"),
        ("McKinney", "McKinney"),
    ],
)
def test_city(raw, expected):
    assert clean(city=raw)["city"] == expected


def test_city_aliases_are_configurable(monkeypatch):
    monkeypatch.setitem(RULES_CONFIG["city_aliases"], "test cty", "Test City")
    assert clean(city="TEST CTY")["city"] == "Test City"
    assert validate(clean(city="Dallas / Austin"))[0]["rule_id"] == "uncertain.city"


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("  007-2  MAIN st. ", "007-2 Main Street"),
        ("121A e. 4TH ave., Apt. 5b", "121A E 4th Avenue Apt 5B"),
        ("11 ST JOHN RD", "11 St John Road"),
        ("17 park blvd # 17", "17 Park Boulevard #17"),
        ("42 1/2 Lake Dr.", "42 1/2 Lake Drive"),
    ],
)
def test_address_preserves_identity(raw, expected):
    assert clean(address=raw)["address"] == expected


def test_audited_changes_are_idempotent_and_leave_raw_values_intact():
    raw = {
        "address": "14  MAIN st",
        "state": "new jersey",
        "zip_code": " 07102-0135",
        "price": "$260,000.00",
        "baths": "1.5",
        "source": "county_records",
        "extras": {"original note": " KEEP this  "},
    }
    unchanged = raw.copy()
    row, changes = normalize(raw)
    assert row["state"] == "NJ"
    assert row["source"] == "County Records"
    assert raw == unchanged and row["extras"] == raw["extras"]
    assert {c["field"] for c in changes} == {"address", "state", "zip_code", "price", "source"}
    for change in changes:
        assert change["old_value"] == raw[change["field"]]
        assert change["new_value"] == row[change["field"]]
        assert change["rule_id"] and change["reason"]
    assert normalize(row) == (row, [])


def test_unknown_source_label_does_not_confer_authority():
    assert clean(source="Unknown")["source"] == "Unknown"
    assert clean(source="External agency")["source"] == "External agency"
    assert clean(source="LEGACY")["source"] == "Legacy System"
    assert clean(source="agent spreadsheet")["source"] == "Agent Spreadsheet"


@pytest.mark.parametrize("raw", ["07102", "07 102 ", "07102-1234", "071021234"])
def test_zip_is_text_and_retains_a_leading_zero(raw):
    assert clean(zip_code=raw)["zip_code"] == "07102"


@pytest.mark.parametrize("raw", ["7102", "0710a", "07102-1", "00000"])
def test_malformed_zip_is_never_padded_or_guessed(raw):
    row = clean(zip_code=raw)
    assert row["zip_code"] == raw
    (issue,) = validate(row)
    assert issue["rule_id"] == "invalid.zip_code"
    assert issue["suggested_value"] is None and not issue["auto_allowed"]


def test_missing_required_and_optional_values():
    assert validate(BASE) == []
    row = clean(
        zip_code="", beds=" ", baths="N/A", repair_estimate=None, estimated_value="", listing_date=""
    )
    issues = validate(row)
    assert {item["field"]: item["penalty"] for item in issues} == {
        "zip_code": 15,
        "beds": 5,
        "baths": 5,
        "repair_estimate": 5,
        "estimated_value": 5,
        "listing_date": 5,
    }
    assert all(item["category"] == "incomplete" and item["suggested_value"] is None for item in issues)
    assert row["zip_code"] is None


def test_currency_and_floor_area():
    row = clean(
        price=" $ 350,000.50 ", square_feet=" 2,100 sq ft ", baths="2.5", repair_estimate="12 500"
    )
    assert row["price"] == 350000.5
    assert row["square_feet"] == 2100
    assert row["baths"] == 2.5
    assert row["repair_estimate"] == 12500
    assert validate(row) == []
    tiny = clean(price="0.000001")
    assert normalize(tiny) == (tiny, [])


@pytest.mark.parametrize(
    ("raw", "iso"),
    [
        ("2025-03-10", "2025-03-10"),
        ("2025/3/10", "2025-03-10"),
        ("March 10, 2025", "2025-03-10"),
        ("13-02-2025", "2025-02-13"),
        ("2/13/2025", "2025-02-13"),
        ("10/10/2026", "2026-10-10"),
        ("2025-03-10T14:30:00Z", "2025-03-10T14:30:00+00:00"),
    ],
)
def test_dates_with_one_valid_reading(raw, iso):
    row = clean(listing_date=raw)
    assert row["listing_date"] == iso and not validate(row)


def test_ambiguous_date_offers_both_readings_without_guessing():
    row = clean(listing_date="03/10/2025")
    (issue,) = validate(row)
    assert row["listing_date"] == issue["original_value"] == "03/10/2025"
    assert issue["review_type"] == "Ambiguous date"
    assert issue["suggested_value"] == "2025-03-10" and not issue["auto_allowed"]
    assert "2025-10-03" in issue["explanation"]
    assert not validate(clean(listing_date=issue["suggested_value"]))


@pytest.mark.parametrize(
    ("field", "raw"),
    [
        ("address", ""),
        ("price", "0"),
        ("price", "-1"),
        ("price", "($1,000.00)"),
        ("price", "12,34"),
        ("price", "1.000,50"),
        ("price", "infinity"),
        ("square_feet", "-85"),
        ("beds", "9.5"),
        ("baths", "-1"),
        ("beds", 110),
        ("listing_date", "2025-02-29"),
        ("listing_date", "13/14/2025"),
    ],
)
def test_invalid_values_are_quarantined(field, raw):
    (issue,) = validate(clean(**{field: raw}))
    assert issue["field"] == field
    assert issue["severity"] == "critical"
    assert issue["category"] == "invalid" and not issue["auto_allowed"]
    assert issue["explanation"] and issue["rule_id"]


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("price", 12),
        ("price", 12_000_000),
        ("square_feet", 120),
        ("square_feet", 45000),
        ("beds", 10),
        ("baths", 11),
    ],
)
def test_outlier_can_be_legitimate(field, value):
    row = clean(**{field: value})
    (issue,) = validate(row)
    assert issue["field"] == field and row[field] == value
    assert issue["category"] == "suspicious" and issue["severity"] == "warning"
    assert issue["penalty"] == 10


def test_local_price_mad_and_postal_consistency_are_contextual():
    rows = [clean(price=180_000 + i * 500) for i in range(10)]
    candidate = clean(price=670_000)
    assert validate(candidate) == []
    stats = json.loads(json.dumps(build_stats(rows + [candidate])))
    assert validate(candidate, stats)[0]["rule_id"] == "outlier.local_price"
    assert validate(clean(city="Hoboken"), stats)[0]["rule_id"] == "conflict.zip_code"
    assert validate(candidate, build_stats(rows[:2])) == []


def test_per_square_foot_outlier_and_extreme_area_do_not_double_count():
    (issue,) = validate(clean(price=1_900_000, square_feet=450))
    assert issue["rule_id"] == "outlier.price_per_sqft"
    (issue,) = validate(clean(price=1_900_000, square_feet=100))
    assert issue["rule_id"] == "outlier.square_feet"


def test_quality_calculations_and_boundaries():
    row, changes = normalize(
        dict(BASE, state="nj", address="14 Main ST", price="0", beds="", baths=14, zip_code="")
    )
    issues = validate(row)
    assert len(changes) == 2
    assert score([], formatting=100) == 90
    assert score(issues, duplicate=True, formatting=len(changes)) == 100 - 30 - 5 - 10 - 15 - 15 - 4
    assert score(issues, duplicate=True) == 25
    assert score(issues + issues, duplicate=True) == 25
    assert score(validate(clean(price=-1, beds=-1, baths=-1, square_feet=-1))) == 0
    assert score([]) == 100
