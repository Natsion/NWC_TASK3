import csv
from pathlib import Path

import pytest

from backend.ingest import (
    FIELDS,
    MAX_BYTES,
    MAX_COLUMNS,
    MAX_ROWS,
    inspect_csv,
    parse_csv,
)


@pytest.mark.parametrize("name", ["messy-properties.csv", "properties.csv"])
def test_provided_files_roundtrip_all_source_data(name):
    path = Path(__file__).resolve().parents[1] / "data" / name
    with path.open(encoding="utf-8-sig", newline="") as handle:
        expected = list(csv.DictReader(handle))
    content = path.read_bytes()
    info = inspect_csv(content, name)
    assert info["count"] == len(expected)
    assert info["preview"] == expected[:10]
    assert info["headers"] == list(expected[0])
    assert info["fields"] == FIELDS
    rows = parse_csv(content, name, info["mapping"])
    assert [raw for raw, _ in rows] == expected
    row = rows[0][1]
    assert row["price"] == expected[0]["list_price"]
    assert row["id"] == expected[0]["id"]
    assert row["estimated_value"] == expected[0]["arv_estimate"]
    assert row["square_feet"] == expected[0]["sqft"]
    assert row["extras"]["status"] == expected[0]["status"]
    if "record_id" in expected[0]:
        assert row["source_record_id"] == expected[0]["record_id"]
        assert row["listing_date"] == expected[0]["listed_date"]


def test_aliases_and_exact_original_values():
    content = (
        "\ufeffProperty Address, ZIP CODE ,Street Address,ARV,Sq. Ft.,List Price ($),Notes,Source\r\n"
        '" 021 St André, Apt 3 ",00123,NA,null,,"$99,000","Hello,\r\n""world""",  \r\n'
        "22 East,04000,,,,0,,Agent\r\n"
    ).encode()
    info = inspect_csv(content, "PROPERTIES.CSV")
    assert info["count"] == 2
    assert info["mapping"] == {
        "address": "Property Address",
        "zip_code": " ZIP CODE ",
        "estimated_value": "ARV",
        "square_feet": "Sq. Ft.",
        "price": "List Price ($)",
        "source": "Source",
    }
    (raw, data), (_, second) = parse_csv(content, "PROPERTIES.CSV", source="County Records")
    assert raw == info["preview"][0]
    assert raw["Source"] == "  "
    assert data["address"] == " 021 St André, Apt 3 "
    assert data["zip_code"] == "00123"
    assert data["price"] == "$99,000"
    assert data["estimated_value"] == "null"
    assert data["square_feet"] == ""
    assert data["source"] == "County Records"
    assert data["extras"] == {"Street Address": "NA", "Notes": 'Hello,\r\n"world"'}
    assert second["source"] == "Agent"


def test_user_mapping_replaces_suggestions_and_unmapped_fields_survive():
    content = b"Location,price,streetAddress\nTest Ave,123,Somewhere\n,,\n"
    assert inspect_csv(content, "x.csv")["mapping"]["address"] == "streetAddress"
    (_, data), (raw, blank) = parse_csv(content, "x.csv", {"address": "Location", "price": ""})
    assert data == {
        "address": "Test Ave",
        "source": "Unknown",
        "extras": {"price": "123", "streetAddress": "Somewhere"},
    }
    assert blank["address"] == ""
    assert raw == {"Location": "", "price": "", "streetAddress": ""}


def test_unrecognized_columns_can_be_previewed_before_mapping():
    content = b"Location,Cost\nA,5"
    assert inspect_csv(content, "x.csv")["mapping"] == {}
    with pytest.raises(ValueError, match="Address"):
        parse_csv(content, "x.csv")
    assert parse_csv(content, "x.csv", {"address": "Location", "price": "Cost"})[0][1]["price"] == "5"


@pytest.mark.parametrize(
    "mapping,error",
    [
        (["address"], "mapping"),
        ({"address": 123}, "mapping"),
        ({}, "Address"),
        ({"address": "missing"}, "missing"),
        ({"address": "address", "price": "address"}, "only one"),
        ({"address": "address", "unexpected": "other"}, "Unknown"),
    ],
)
def test_invalid_mapping(mapping, error):
    with pytest.raises(ValueError, match=error):
        parse_csv(b"address,other\nA,2", "x.csv", mapping)


@pytest.mark.parametrize(
    "content,error",
    [
        (b"", "header"),
        (b"address,city\n", "no records"),
        (b"address,,price\nX,Y,1", "name"),
        (b"address, ADDRESS \na,b", "Duplicate"),
        (b"address,city\nx", "line 2"),
        (b"address,city\nx,y,z", "line 2"),
        (b"address\nA\n\nB", "line 3"),
        (b'address\n"unclosed', "Malformed"),
        (b"address\n\xff", "UTF-8"),
        (b"address\nA\0B", "null"),
        (b"address\n" + b"a\n" * 10 + b"bad,row", "line 12"),
    ],
)
def test_invalid_csv_is_rejected_even_at_preview(content, error):
    with pytest.raises(ValueError, match=error):
        inspect_csv(content, "x.csv")


def test_upload_limits():
    with pytest.raises(ValueError, match="extension"):
        inspect_csv(b"address\nA", "file.csv.exe")
    with pytest.raises(ValueError, match="MiB"):
        inspect_csv(b"x" * (MAX_BYTES + 1), "x.csv")
    with pytest.raises(ValueError, match="records"):
        inspect_csv(b"address\n" + b"A\n" * (MAX_ROWS + 1), "x.csv")
    with pytest.raises(ValueError, match="columns"):
        inspect_csv(b",".join(str(i).encode() for i in range(MAX_COLUMNS + 1)), "x.csv")
