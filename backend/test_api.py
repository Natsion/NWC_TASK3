"""Exercise the public API and durable SQLite state without external services."""

import csv
import io
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient


@pytest.fixture
def database_path(tmp_path, monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    path = tmp_path / "test.db"
    monkeypatch.setenv("VERITY_DATABASE_URL", f"sqlite:///{path}")
    return path


def open_app(path):
    from backend.main import create_app

    return TestClient(create_app(f"sqlite:///{path}"))


@pytest.fixture
def client(database_path):
    with open_app(database_path) as session:
        yield session


def success(response):
    assert response.is_success, response.text
    return response.json()


def get(client, path):
    return success(client.get("/api/" + path))


def post(client, path, **body):
    return success(client.post("/api/" + path, json=body))


def refused(response):
    assert response.status_code in (400, 409, 422), response.text
    assert response.json()["detail"]


def preview(client, content, name="properties.csv"):
    return client.post("/api/imports/preview", files={"file": (name, content, "text/csv")})


def upload(client, content, **options):
    stage = success(preview(client, content))
    return post(client, f"imports/{stage['id']}/confirm", **options)


def export(client, kind="clean"):
    response = client.get(f"/api/export/{kind}")
    assert response.is_success, response.text
    assert "text/csv" in response.headers["content-type"]
    assert "attachment" in response.headers["content-disposition"]
    return list(csv.DictReader(io.StringIO(response.content.decode("utf-8-sig"), newline="")))


def pending(client):
    return [r for r in get(client, "reviews") if r["status"] in ("pending", "deferred")]


HEADER = "record_id,address,city,state,zip,list_price,source,listed_date,notes\n"
CLEAN = "A,123 Main Street,Dallas,TX,75201,350000,County Records,2025-02-16,first\n"
AMBIGUOUS = 'B,123 MAIN ST.,DALLAS,tx,75201,"$350,000",county_records,03/10/2025,"test, unit"\n'
CONFLICT = "C,123 Main St,Dallas,TX,75201,530000,Partner Feed,2025-02-16,second\n"


def test_upload_is_staged_and_mapping_is_explicit(client):
    assert get(client, "dashboard")["latest"] is None
    stage = success(
        preview(client, "Location,Cost,City,State,Zip,Extra\n22 Ash Rd,246000,Boston,MA,02108,abc\n")
    )
    assert stage["count"] == 1
    assert stage["preview"][0]["Zip"] == "02108"
    assert "address" not in stage["mapping"]
    assert get(client, "properties") == []
    endpoint = f"imports/{stage['id']}/confirm"
    mapping = {**stage["mapping"], "address": "Location", "price": "Cost"}
    job = post(client, endpoint, mapping=mapping, source="Agent Spreadsheet")
    assert job["status"] == "completed"
    assert job["summary"]["clean"] == 1
    (row,) = get(client, "properties")
    assert row["data"]["extras"] == {"Extra": "abc"}
    assert row["data"]["source"] == "Agent Spreadsheet"
    assert export(client)[0]["zip_code"] == "02108"
    refused(client.post("/api/" + endpoint, json={"mapping": mapping}))
    assert len(get(client, "properties")) == 1
    assert len(export(client, "original")) == 1


def test_cancelled_preview_cannot_be_promoted(client):
    staged = success(preview(client, HEADER + CLEAN))
    path = f"/api/imports/{staged['id']}"
    assert success(client.delete(path))["cancelled"]
    refused(client.post(f"{path}/confirm", json={}))
    assert get(client, "dashboard")["latest"] is None
    assert get(client, "properties") == []
    assert export(client, "original") == []


def test_approved_date_is_durable_and_traceable(database_path):
    with open_app(database_path) as client:
        job = upload(client, HEADER + AMBIGUOUS)
        summary = job["summary"]
        assert summary["review"] == summary["total"] == summary["corrected"] == 1
        assert summary["before"] < summary["score"] == 90
        assert summary["found"]["Formatting"] == 1
        assert summary["remaining"] == {"Ambiguous dates": 1}
        assert not job["assistance"]["ai"] and job["assistance"]["text"]
        assert export(client) == []
        (record,) = export(client, "review")
        assert record["listing_date"] == "03/10/2025"
        (issue,) = pending(client)
        assert issue["original_value"] == "03/10/2025"
        assert issue["suggested_value"] == "2025-03-10"
        resolution = f"reviews/{issue['id']}"
        result = post(client, resolution, action="approve")
        assert result["data"]["listing_date"] == issue["suggested_value"]
        assert result["score"] == 100
        assert result["status"] == "clean"

    with open_app(database_path) as client:
        prop = get(client, f"properties/{result['id']}")
        assert prop["data"] == result["data"]
        assert prop["sources"][0]["raw"]["listed_date"] == "03/10/2025"
        assert prop["sources"][0]["mapped"]["listing_date"] == "03/10/2025"
        (original,) = export(client, "original")
        assert original["address"] == "123 MAIN ST."
        assert original["notes"] == "test, unit"
        assert original["list_price"] == "$350,000"
        assert original["listed_date"] == "03/10/2025"
        (clean,) = export(client)
        assert clean["address"] == "123 Main Street"
        assert clean["listing_date"] == "2025-03-10"
        assert clean["price"] == "350000"
        dashboard = get(client, "dashboard")
        assert dashboard["metrics"]["score"] == 100
        assert dashboard["metrics"]["remaining"] == {}
        assert dashboard["metrics"]["found"] == summary["found"]
        assert dashboard["latest"]["summary"] == summary
        assert pending(client) == []
        assert get(client, resolution)["resolution"] == "approve"
        refused(client.post("/api/" + resolution, json={"action": "reject"}))
        (event,) = [a for a in prop["history"] if a["action"] == "Approved suggestion"]
        assert event["old_value"] == "03/10/2025" and event["new_value"] == "2025-03-10"
        assert event["rule_id"] == issue["rule_id"] and event["import_id"] == job["id"]
        assert event["human_approved"] and not event["ai_assisted"]
        assert any(
            a["action"] == "Auto-corrected"
            and a["field"] == "city"
            and a["old_value"] == "DALLAS"
            and a["new_value"] == "Dallas"
            for a in prop["history"]
        )
        assert event["id"] in {a["id"] for a in get(client, "audit")["items"]}
        filtered = success(
            client.get(
                "/api/audit",
                params={
                    "q": f"PROP-{prop['id']:04d}",
                    "date": event["created_at"][:10],
                    "action": event["action"],
                    "actor": event["actor"],
                },
            )
        )
        assert filtered["total"] == 1 and filtered["items"][0]["id"] == event["id"]
        assert get(client, "audit?q=NoSuchAddress")["total"] == 0
        assert "Approved suggestion" in {a["action"] for a in export(client, "audit")}


def test_rejected_suggestion_does_not_become_canonical(client):
    upload(client, HEADER + AMBIGUOUS)
    (item,) = pending(client)
    result = post(client, f"reviews/{item['id']}", action="reject")
    stored = get(client, f"properties/{result['id']}")
    assert stored["data"] == item["property"]["data"]
    assert stored["status"] == "rejected"
    assert pending(client) == []
    assert export(client) == []
    assert export(client, "rejected")[0]["listing_date"] == "03/10/2025"
    assert any(a["action"] == "Rejected correction" for a in stored["history"])
    assert get(client, "dashboard")["metrics"]["rejected"] == 1


def test_review_edit_is_atomic_and_quarantine_cannot_be_waived(client):
    upload(client, HEADER + CLEAN.replace("350000", "0"))
    (issue,) = pending(client)
    assert issue["property"]["status"] == "rejected"
    assert export(client, "rejected")[0]["price"] == "0"
    endpoint = f"reviews/{issue['id']}"
    for invalid in (
        {"action": "false_positive"},
        {"action": "approve"},
        {"action": "edit", "value": "-30"},
    ):
        refused(client.post("/api/" + endpoint, json=invalid))
        assert pending(client)[0]["status"] == "pending"
        assert get(client, "properties")[0]["data"]["price"] == 0
        assert export(client) == []
    fixed = post(client, endpoint, action="edit", value="$241,200")
    assert fixed["data"]["price"] == 241200
    assert fixed["status"] == "clean"
    assert export(client, "rejected") == []
    assert export(client)[0]["price"] == "241200"
    assert export(client, "original")[0]["list_price"] == "0"
    edits = [a for a in get(client, "audit")["items"] if a["action"] == "Edited value"]
    assert len(edits) == 1 and edits[0]["old_value"] == 0 and edits[0]["new_value"] == 241200


def test_defer_accept_outlier_and_reopen_on_new_value(client):
    upload(client, HEADER + CLEAN.replace("350000", "5000000"))
    (issue,) = pending(client)
    assert issue["category"] == "suspicious"
    endpoint = f"reviews/{issue['id']}"
    post(client, endpoint, action="defer")
    assert get(client, endpoint)["status"] == "deferred"
    assert export(client) == []
    accepted = post(client, endpoint, action="false_positive")
    assert accepted["status"] == "clean"
    assert export(client)[0]["price"] == "5000000"
    path = f"properties/{accepted['id']}"
    changed = post(client, path, version=accepted["version"], values={"price": "7500000"})
    assert changed["version"] > accepted["version"]
    assert pending(client)[0]["original_value"] == 7500000
    assert export(client) == []
    refused(
        client.post(
            "/api/" + path, json={"version": accepted["version"], "values": {"price": "420000"}}
        )
    )
    assert get(client, path)["data"]["price"] == 7500000


def test_failure_after_flush_rolls_back_without_touching_trusted_rows(client, monkeypatch):
    from backend import workflow

    upload(client, HEADER + CLEAN)
    original = export(client, "original")
    trusted = export(client)
    refused(preview(client, HEADER + "extra,missing,columns\n"))
    staged = success(preview(client, HEADER + CONFLICT))
    refused(
        client.post(f"/api/imports/{staged['id']}/confirm", json={"mapping": {"address": "unknown"}})
    )

    def fail_matching(*args, **kwargs):
        raise ValueError("Simulated error after staging source and property rows.")

    monkeypatch.setattr(workflow, "find_matches", fail_matching)
    staged = success(preview(client, HEADER + CONFLICT))
    refused(client.post(f"/api/imports/{staged['id']}/confirm", json={}))
    assert export(client) == trusted
    assert export(client, "original") == original
    assert len(get(client, "properties")) == 1
    assert pending(client) == []
    dashboard = get(client, "dashboard")
    assert dashboard["latest"]["status"] == "completed"
    assert sum(job["status"] == "failed" for job in dashboard["imports"]) == 2
    assert get(client, "audit?action=Import%20failed")["total"] == 2


def test_cross_import_conflict_protects_existing_property_and_separation_persists(client):
    upload(client, HEADER + CLEAN)
    first = export(client)
    second = upload(client, HEADER + CONFLICT)
    assert export(client) == first
    (issue,) = pending(client)
    assert issue["import_id"] == second["id"]
    assert issue["related"]["status"] == "clean"
    assert issue["property"]["status"] == "review"
    result = post(client, f"reviews/{issue['id']}", action="separate")
    assert result["status"] == "clean"
    post(client, f"properties/{result['id']}", version=result["version"], values={"price": "525000"})
    assert pending(client) == []
    assert {r["price"] for r in export(client)} == {"350000", "525000"}
    assert len(export(client, "original")) == 2


def test_merge_requires_explicit_choice_and_current_versions(client):
    upload(client, HEADER + CLEAN)
    upload(client, HEADER + CONFLICT)
    (issue,) = pending(client)
    path = f"reviews/{issue['id']}"
    comparison = get(client, path)
    assert comparison["match"]["evidence"] and comparison["match"]["score"] >= 70
    assert comparison["originals"]["a"]["address"] == "123 Main Street"
    assert comparison["originals"]["b"]["address"] == "123 Main St"
    assert not comparison["assistance"]["ai"] and comparison["assistance"]["text"]
    price = comparison["comparison"]["price"]
    assert price["conflict"] and price["choice"] is None and price["reason"]
    versions = [issue["related"]["version"], issue["property"]["version"]]
    refused(client.post("/api/" + path, json={"action": "merge", "versions": versions}))
    refused(
        client.post(
            "/api/" + path, json={"action": "merge", "versions": [0, 0], "values": {"price": "450000"}}
        )
    )
    assert export(client)[0]["price"] == "350000"
    merged = post(client, path, action="merge", versions=versions, values={"price": "450000"})
    assert merged["id"] == issue["related_id"]
    prop = get(client, f"properties/{merged['id']}")
    assert prop["data"]["price"] == 450000
    assert {s["raw"]["list_price"] for s in prop["sources"]} == {"350000", "530000"}
    assert len(export(client, "original")) == 2
    assert [r["price"] for r in export(client)] == ["450000"]
    assert pending(client) == []
    assert any(a["action"] == "Merged records" for a in prop["history"])


def test_three_way_duplicate_merge_retires_obsolete_pairs(client):
    job = upload(client, HEADER + CLEAN + CONFLICT + CLEAN.replace("A,", "D,", 1))
    assert job["summary"]["groups"] == 1
    assert len(pending(client)) == 3
    assert export(client) == []
    for remaining in (1, 0):
        # Merge the two newest first so source links must move twice.
        issue = max(pending(client), key=lambda r: r["related_id"])
        versions = [issue["related"]["version"], issue["property"]["version"]]
        result = post(
            client,
            f"reviews/{issue['id']}",
            action="merge",
            versions=versions,
            values={"price": "350000"},
        )
        assert len(pending(client)) == remaining
    final = get(client, f"properties/{result['id']}")
    assert final["status"] == "clean"
    assert {s["raw"]["record_id"] for s in final["sources"]} == {"A", "C", "D"}
    assert len(export(client)) == 1 and len(export(client, "original")) == 3
    assert get(client, "dashboard")["metrics"]["groups"] == 0


def test_address_edits_recompute_duplicate_queue_and_scores(client):
    upload(client, HEADER + CLEAN + CONFLICT.replace("123", "789"))
    assert len(export(client)) == 2 and pending(client) == []
    prop = get(client, "properties")[1]
    path = f"properties/{prop['id']}"
    changed = post(client, path, version=prop["version"], values={"address": "123 Main St"})
    assert changed["status"] == "review"
    assert {p["score"] for p in get(client, "properties")} == {85}
    assert len(pending(client)) == 1 and export(client) == []
    post(client, path, version=changed["version"], values={"address": "789 Main St"})
    assert pending(client) == [] and len(export(client)) == 2
    assert {p["score"] for p in get(client, "properties")} == {100}
    assert get(client, "reviews")[0]["resolution"] == "superseded"


def test_audit_is_append_only_even_for_database_writes(client, database_path):
    upload(client, HEADER + CLEAN)
    with sqlite3.connect(database_path) as db:
        with pytest.raises(sqlite3.IntegrityError, match="append-only"):
            db.execute("DELETE FROM audit_events")
        with pytest.raises(sqlite3.IntegrityError, match="append-only"):
            db.execute("UPDATE audit_events SET reason = 'replaced'")


def test_real_file_counts_match_exports_and_dashboard(client):
    path = Path(__file__).resolve().parents[1] / "data" / "messy-properties.csv"
    with path.open(encoding="utf-8-sig", newline="") as source:
        rows = list(csv.DictReader(source))
    staged = success(preview(client, path.read_bytes(), path.name))
    assert staged["preview"] == rows[:10]
    job = post(client, f"imports/{staged['id']}/confirm", mapping=staged["mapping"])
    dashboard = get(client, "dashboard")
    assert dashboard["latest"]["id"] == job["id"]
    counts = dashboard["metrics"]
    assert counts["total"] == len(rows)
    assert counts["before"] < counts["score"]
    assert counts["corrected"] > 0 and counts["groups"] > 0
    assert sum(counts[key] for key in ("clean", "rejected", "review")) == len(rows)
    for key in ("clean", "rejected", "review"):
        assert len(export(client, key)) == counts[key]
    originals = export(client, "original")
    assert len(originals) == len(rows)
    assert [{k: row[k] for k in rows[0]} for row in originals] == rows


def test_two_tabs_confirm_in_reverse_order(client):
    first = success(preview(client, HEADER + CLEAN))
    second = success(preview(client, HEADER + CONFLICT))
    post(client, f"imports/{second['id']}/confirm")
    latest = post(client, f"imports/{first['id']}/confirm")
    assert latest["summary"]["review"] == latest["summary"]["pairs"] == 1
    assert pending(client)[0]["import_id"] == first["id"]
    assert [row["price"] for row in export(client)] == ["530000"]


def test_corrections_are_frozen_per_import(client):
    job = upload(client, HEADER + AMBIGUOUS)
    path = f"imports/{job['id']}/corrections"
    changes = get(client, path)
    assert len(changes) == job["summary"]["fixes"]
    price = next(c for c in changes if c["field"] == "price")
    assert (price["old_value"], price["new_value"]) == ("$350,000", 350000)
    assert price["source_record_id"] == "B"
    row = get(client, "properties")[0]
    post(client, f"properties/{row['id']}", values={"price": "$360,000"}, version=row["version"])
    upload(client, HEADER + CONFLICT)
    assert get(client, path) == changes


def test_separation_is_specific_to_reviewed_identity(client):
    upload(client, HEADER + CLEAN.replace("Main", "Magnloia") + CONFLICT.replace("Main", "Magnolia"))
    (pair,) = pending(client)
    post(client, f"reviews/{pair['id']}", action="separate", reviewer="Casey")
    assert len(export(client)) == 2
    prop = get(client, "properties")[0]
    path = f"properties/{prop['id']}"
    row = post(client, path, values={"price": 289000}, version=prop["version"], reviewer="Casey")
    assert not pending(client)
    post(client, path, values={"address": "123 Magnolia Street"}, version=row["version"])
    assert len(pending(client)) == 1 and not export(client)
    assert get(client, "audit?actor=Casey")["total"] == 2


def test_price_per_area_waiver_requires_the_same_evidence(client):
    upload(client, "address,city,state,zip,price,sqft\n117 River Way,Dallas,TX,75201,40000,5000\n")
    (check,) = pending(client)
    post(client, f"reviews/{check['id']}", action="false_positive")
    assert len(export(client)) == 1
    p = get(client, "properties")[0]
    post(client, f"properties/{p['id']}", version=p["version"], values={"square_feet": "10000"})
    (fresh,) = pending(client)
    assert fresh["id"] != check["id"]
    assert fresh["rule_id"] == "outlier.price_per_sqft"
    assert not export(client)
