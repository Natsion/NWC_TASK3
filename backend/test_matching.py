from datetime import UTC, datetime, timedelta

import pytest

from backend.matching import WEIGHTS, compare, find_matches

TODAY = datetime.now(UTC).date()


def row(**changes):
    return {
        "id": "Property 001",
        "source": "County Records",
        "source_record_id": "AB",
        "address": "123 Main Street",
        "city": "Dallas",
        "state": "TX",
        "zip_code": "75201",
        "beds": 3,
        "baths": 2.5,
        "square_feet": 2000,
        "price": 350000,
        "listing_date": TODAY.isoformat(),
        **changes,
    }


@pytest.mark.parametrize(
    "change",
    [
        {},
        {"address": "123 MAIN ST."},
        {"address": "123 Main St", "price": 12, "source": "Manual Entry"},
        {"zip_code": "75201-0002", "source_record_id": "ZZ", "id": "Other"},
    ],
)
def test_identity_not_price_or_feed_identifier_controls_matching(change):
    (result,) = find_matches({42: row(), 4: row(**change)})
    assert (result["a"], result["b"]) == (4, 42)
    assert result["score"] == 100
    assert result["level"] == "Very high"
    assert sum(item["points"] for item in result["evidence"]) == result["score"]
    assert all(item["detail"] for item in result["evidence"])


@pytest.mark.parametrize(
    "left, right",
    [
        ("123 Main St", "124 Main St"),
        ("123 Main St", "123 Maine St"),
        ("123 Main St", "123 Main Ave"),
        ("123 Main St", "123 Martin St"),
        ("123 Main St", "123 Main St #4"),
        ("123 Main St Apt 5", "123 Main St Unit 6"),
        ("123 Main St Building A Apt 5", "123 Main St Building B Apt 5"),
        ("123 Main St Floor 2", "123 Main St Unit 2"),
        ("123 Main St N", "123 Main St S"),
        ("123 N Main St", "123 South Main St"),
        ("12.3 Main St", "123 Main St"),
        ("123 124th Street", "123 125th Street"),
        ("Main St", "Main St"),
        ("", ""),
    ],
)
def test_similar_but_distinct_properties_or_missing_identity(left, right):
    assert not find_matches({1: row(address=left), 2: row(address=right)})


def test_equal_direction_and_unit_abbreviations_are_supported():
    (pair,) = find_matches(
        {1: row(address="2-3 W Hickory St Apt 1B"), 2: row(address="2-3 West Hickory Street, #1b")}
    )
    assert pair["score"] == 100


def test_state_and_location_gates():
    assert not find_matches({1: row(), 2: row(state="GA")})
    assert not find_matches({1: row(), 2: row(city="Austin", zip_code="78701")})
    assert not find_matches({1: row(city=None, zip_code=None), 2: row()})


@pytest.mark.parametrize("code", [None, "", "1234", "00000"])
def test_missing_or_malformed_zip_never_earns_credit(code):
    (result,) = find_matches({1: row(zip_code=code), 2: row(zip_code=code)})
    assert result["score"] == 90
    assert result["level"] == "High"


def test_likely_typo_gets_partial_credit_and_requires_other_evidence():
    first = row(address="123 Magnloia Street")
    second = row(address="123 Magnolia St")
    (result,) = find_matches({1: first, 2: second})
    assert 70 <= result["score"] < 85
    assert result["level"] == "Possible"
    assert not find_matches({1: first, 2: {**second, "zip_code": None, "state": None}})


def test_new_import_only_compares_pairs_touching_this_batch_once():
    rows = {i: row() for i in (5, 7, 4, 9)}
    matches = find_matches(rows, {4, 7})
    assert [(m["a"], m["b"]) for m in matches] == [(4, 5), (4, 7), (4, 9), (5, 7), (7, 9)]
    assert not find_matches(rows, set())
    assert len(find_matches(rows)) == 6


def test_weights_can_change_and_must_total_one_hundred():
    rows = {1: row(), 2: row(zip_code=None)}
    (result,) = find_matches(rows, weights={**WEIGHTS, "ZIP": 12, "House number": 23})
    assert result["score"] == 88
    with pytest.raises(ValueError):
        find_matches(rows, weights={**WEIGHTS, "ZIP": 12})


def test_different_fresh_sources_preferred_per_field_for_minor_disagreements():
    left = row(extras={"vendor_reference": "test"})
    right = row(
        source="Partner Feed",
        square_feet=2040,
        price=360000,
        last_updated=TODAY.isoformat() + "T00:00:00+00:00",
    )
    result = compare(left, right, set(), set())
    assert result["price"]["choice"] == "b"
    assert result["price"]["value"] == 360000
    assert "Partner Feed" in result["price"]["reason"]
    assert result["square_feet"]["choice"] == "a"
    assert result["square_feet"]["conflict"]
    assert not result["city"]["conflict"]
    assert not {"source", "source_record_id", "id", "extras"} & result.keys()
    assert left["price"] == 350000


@pytest.mark.parametrize(
    "changes, unsafe",
    [
        ({"price": 600000}, set()),
        ({"source": "Unknown vendor"}, set()),
        ({"source": "County Records"}, set()),
        ({"last_updated": (TODAY - timedelta(days=91)).isoformat()}, set()),
        ({"listing_date": (TODAY + timedelta(days=1)).isoformat()}, set()),
        ({"listing_date": "02/01/2031"}, set()),
        ({"listing_date": None}, set()),
        ({}, {"price"}),
        ({}, {"listing_date"}),
    ],
)
def test_price_requires_manual_selection_when_evidence_is_insufficient(changes, unsafe):
    right = row(**{"source": "Partner Feed", "price": 351000, **changes})
    result = compare(row(), right, set(), unsafe)["price"]
    assert result["conflict"]
    assert result["choice"] is result["value"] is None
    assert result["reason"]


def test_unknowns_and_material_disagreements_are_not_filled_silently():
    left = row(zip_code=None, beds=None, repair_estimate=30000)
    right = row(source="Partner Feed", beds=None, baths=3, repair_estimate=20000)
    result = compare(left, right, {"zip_code", "beds"}, {"beds"})
    assert result["zip_code"]["choice"] == "b"
    assert result["beds"]["value"] is None
    assert not result["beds"]["conflict"]
    assert result["baths"]["choice"] is None
    assert result["repair_estimate"]["choice"] is None


def test_no_source_preselection_after_a_previous_merge():
    merged = row(_mixed=True)
    other = row(source="Partner Feed", price=351000, beds=None)
    for a, b in ((merged, other), (other, merged)):
        result = compare(a, b, set(), set())
        assert "_mixed" not in result
        assert result["price"]["choice"] is None
        assert "multiple sources" in result["price"]["reason"]
        assert result["beds"]["choice"] is None
        assert not result["city"]["conflict"]
