"""Derived metrics and deterministic exports. Import-time snapshots never change."""

import csv
import io
import json
from collections import Counter, defaultdict
from statistics import mean

from sqlalchemy import func, select

from .db import Audit, Property, Raw
from .engine import OPTIONAL, REQUIRED
from .ingest import FIELDS
from .workflow import OPEN, active_checks, issues_for


def columns(row, exclude=()):
    return {c.name: getattr(row, c.name) for c in row.__table__.columns if c.name not in exclude}


def public_job(job):
    return columns(job, ("payload", "stats", "mapping"))


def groups(pairs):
    parents = {}

    def root(k):
        while parents.setdefault(k, k) != k:
            parents[k] = parents[parents[k]]
            k = parents[k]
        return k

    for a, b in pairs:
        parents[root(b)] = root(a)
    return len({root(k) for k in parents})


def category(r):
    if r.related_id:
        return "Duplicates"
    if r.field in ("beds", "baths") and r.category == "incomplete":
        return "Missing beds or baths"
    if r.field == "zip_code":
        return "Missing ZIP codes" if r.category == "incomplete" else "ZIP discrepancies"
    if r.field in ("listing_date", "last_updated") and r.category != "incomplete":
        return "Ambiguous dates" if r.category == "suspicious" else "Invalid dates"
    if r.field == "square_feet":
        return "Missing floor area" if r.category == "incomplete" else r.review_type
    return r.review_type


def metrics(s, job):
    records = list(s.scalars(select(Property).where(Property.import_id == job.id)))
    active = {p.id: p for p in records if p.status != "merged"}
    checks = active_checks(active, issues_for(s, active.keys()))
    counts = Counter(p.status for p in records)
    distribution = Counter()
    pending, duplicate_pairs, duplicates = set(), set(), set()
    issues = set()
    sources = defaultdict(list)
    valid = consistent = present = cells = 0
    for k, p in active.items():
        rows = checks[k]
        pending.update(r.id for r in rows if r.status in OPEN)
        for r in rows:
            if r.related_id:
                duplicate_pairs.add((r.property_id, r.related_id))
                duplicates.add(k)
            else:
                issues.add((k, r.field))
        distribution.update({category(r) for r in rows})
        sources[p.data.get("source") or "Unknown"].append(p)
        valid += not any(r.category == "invalid" for r in rows)
        consistent += not any(r.category == "suspicious" for r in rows)
        for field in (*REQUIRED, *OPTIONAL):
            if field in REQUIRED or field in p.data:
                cells += 1
                present += p.data.get(field) not in ("", None)

    def pct(x, total):
        return round(100 * x / total, 1) if total else None

    def average(rows, key="score"):
        return round(mean(getattr(p, key) for p in rows), 1) if rows else None

    total = len(active)
    corrected = sum(p.corrections > 0 for p in records)
    fixes = sum(p.corrections for p in records)
    original = job.summary or {}
    found = original.get("found") or {**distribution, "Formatting": corrected}
    return {
        "total": len(records),
        "active": total,
        "clean": counts["clean"],
        "review": counts["review"],
        "rejected": counts["rejected"],
        "merged": counts["merged"],
        "corrected": corrected,
        "imported": len(records) - counts["rejected"],
        "processed": len(records),
        "valid": valid,
        "fixes": fixes,
        "pending": len(pending),
        "pairs": len(duplicate_pairs),
        "groups": groups(duplicate_pairs),
        "duplicates": len(duplicates),
        "issues": len(issues) + len(duplicate_pairs),
        "found": found,
        "remaining": distribution,
        "score": average(active.values()),
        "before": average(records, "before"),
        "dimensions": {
            "Completeness": pct(present, cells),
            "Validity": pct(valid, total),
            "Consistency": pct(consistent, total),
            "Uniqueness": pct(total - len(duplicates), total),
        },
        "sources": sorted(
            [
                {
                    "name": name,
                    "count": len(rows),
                    "score": average(rows),
                    "before": average(rows, "before"),
                    "clean": sum(p.status == "clean" for p in rows),
                }
                for name, rows in sources.items()
            ],
            key=lambda x: (-x["score"], x["name"]),
        ),
    }


KINDS = {
    "clean": "Clean records",
    "original": "Original rows",
    "review": "Needs review",
    "rejected": "Rejected records",
    "audit": "Audit history",
}


def export_counts(s):
    counts = dict(s.execute(select(Property.status, func.count()).group_by(Property.status)).all())
    return {k: counts.get(k, 0) for k in KINDS} | {
        "original": s.scalar(select(func.count()).select_from(Raw)),
        "audit": s.scalar(select(func.count()).select_from(Audit)),
    }


def csv_data(s, kind):
    if kind not in KINDS:
        raise ValueError("Unknown export type.")
    if kind == "audit":
        fields = [c.name for c in Audit.__table__.columns]
        rows = (
            {
                k: json.dumps(v, ensure_ascii=False) if isinstance(v, (list, dict)) else v
                for k, v in columns(a).items()
            }
            for a in s.scalars(select(Audit).order_by(Audit.id))
        )
    elif kind == "original":
        rows = list(s.scalars(select(Raw.raw).order_by(Raw.id)))
        fields = list(dict.fromkeys(col for row in rows for col in row)) or FIELDS
    else:
        props = list(s.scalars(select(Property).where(Property.status == kind).order_by(Property.id)))
        fields = ["property_id", *FIELDS, "record_status", "quality_score", "import_id"]
        extras = {}
        for p in props:
            for col in p.data.get("extras", {}):
                if col not in extras:
                    name = col
                    while name in fields:
                        name = "extra_" + name
                    fields.append(name)
                    extras[col] = name
        rows = [
            dict(
                {field: p.data.get(field) for field in FIELDS},
                **{extras[k]: v for k, v in p.data.get("extras", {}).items()},
                property_id=f"PROP-{p.id:04d}",
                record_status=p.status,
                quality_score=p.score,
                import_id=p.import_id,
            )
            for p in props
        ]
    output = io.StringIO(newline="")
    writer = csv.DictWriter(output, fieldnames=fields)
    writer.writeheader()
    writer.writerows(rows)
    return output.getvalue()
