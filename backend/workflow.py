"""Promotion, human decisions, and the shared trust boundary for metrics and export."""

from collections import defaultdict

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from .db import Audit, Job, Link, Property, Raw, Review, now
from .engine import build_stats, normalize, score, validate
from .ingest import FIELDS, parse_csv
from .matching import compare, find_matches

OPEN = ("pending", "deferred")
UNSETTLED = (*OPEN, "rejected")
EDITABLE = set(FIELDS) - {"id", "source", "source_record_id"}


def log(
    s,
    job,
    prop,
    action,
    reason,
    *,
    actor="Verity",
    field=None,
    old_value=None,
    new_value=None,
    rule_id=None,
    assisted=False,
    approved=False,
):
    s.add(
        Audit(
            import_id=job,
            property_id=prop,
            actor=s.info.get("reviewer", actor) if actor == "Reviewer" else actor,
            action=action,
            field=field,
            old_value=old_value,
            new_value=new_value,
            rule_id=rule_id,
            reason=reason,
            ai_assisted=assisted,
            human_approved=approved,
        )
    )


def issues_for(s, ids, statuses=UNSETTLED):
    return list(
        s.scalars(
            select(Review)
            .where(
                or_(Review.property_id.in_(ids), Review.related_id.in_(ids)),
                Review.status.in_(statuses),
            )
            .order_by(Review.id)
        )
    )


def add_issue(s, p, issue):
    item = Review(
        property_id=p.id,
        import_id=p.import_id,
        **{k: v for k, v in issue.items() if k != "auto_allowed"},
    )
    s.add(item)
    log(
        s,
        p.import_id,
        p.id,
        "Issue detected",
        item.explanation,
        field=item.field,
        old_value=item.original_value,
        rule_id=item.rule_id,
    )
    return item


def active_checks(properties, items):
    """A new import can block its own rows, never withdraw an older trusted record."""
    checks = defaultdict(list)
    for r in items:
        if r.status not in UNSETTLED:
            continue
        for key in (r.property_id, r.related_id):
            if key in properties and (not r.related_id or r.import_id == properties[key].import_id):
                checks[key].append(r)
    return checks


def refresh(s, props, initial=False):
    rows = {p.id: p for p in props if p.status != "merged"}
    if not rows:
        return
    checks = active_checks(rows, issues_for(s, rows.keys()))
    for key, p in rows.items():
        issues = checks[key]
        rejected = any(r.severity == "critical" or r.status == "rejected" for r in issues)
        status = "rejected" if rejected else ("review" if issues else "clean")
        if p.status != status:
            log(
                s,
                p.import_id,
                key,
                "Status changed",
                {
                    "clean": "All required checks passed. Eligible for clean export.",
                    "review": "Unresolved checks require a decision.",
                    "rejected": "Quarantined after critical validation or a rejected correction.",
                }[status],
                field="record_status",
                old_value=p.status,
                new_value=status,
            )
        p.status = status
        problems = [{"field": r.field, "penalty": r.penalty} for r in issues if not r.related_id]
        has_match = any(r.related_id for r in issues)
        p.score = score(problems, has_match)
        if initial:
            p.before = score(problems, has_match, p.corrections)


def close(item, action, status="resolved"):
    item.resolution = action
    item.status = status
    item.resolved_at = now()


def identity(a, b):
    """Scope a keep-separate decision to the addresses the reviewer actually saw."""
    return [[p.data.get(k) for k in ("address", "city", "state", "zip_code")] for p in (a, b)]


def sync_matches(s, changed, initial=False):
    # Only the address blocks intersecting these IDs need scoring.
    props = {p.id: p for p in s.scalars(select(Property).where(Property.merged_into.is_(None)))}
    pairs = find_matches({k: p.data for k, p in props.items()}, set(changed))
    open_pairs = {}
    separate = {}
    touched = set(changed)
    if not initial:
        for r in s.scalars(
            select(Review)
            .where(
                Review.related_id.is_not(None),
                or_(Review.property_id.in_(changed), Review.related_id.in_(changed)),
            )
            .order_by(Review.id)
        ):
            pair = tuple(sorted((r.property_id, r.related_id)))
            if r.status in OPEN:
                open_pairs[pair] = r
            elif r.resolution == "separate":
                separate[pair] = r.match.get("identity")
    for pair in pairs:
        a, b = pair["a"], pair["b"]
        if (a, b) in open_pairs:
            old = open_pairs.pop((a, b))
            if old.match != pair:
                log(
                    s,
                    old.import_id,
                    b,
                    "Match recalculated",
                    match_reason(pair),
                    field="match_score",
                    old_value=old.match["score"],
                    new_value=pair["score"],
                    rule_id=old.rule_id,
                )
            old.match = pair
            old.explanation = match_reason(pair)
            continue
        left, right = props[a], props[b]
        if separate.get((a, b)) == identity(left, right):
            continue
        # Job IDs follow preview order. Property IDs follow confirmation order.
        job = right.import_id
        # Keep the older property in column A and attach the review to the new row.
        s.add(
            Review(
                property_id=b,
                related_id=a,
                import_id=job,
                rule_id="match.address",
                field="duplicate",
                severity="warning",
                category="duplicate",
                penalty=15,
                review_type="Duplicate conflict",
                original_value=right.data.get("address"),
                explanation=match_reason(pair),
                match=pair,
            )
        )
        log(
            s,
            job,
            b,
            "Match detected",
            match_reason(pair),
            field="duplicate",
            new_value=a,
            rule_id="match.address",
        )
        touched.update((a, b))
    for r in open_pairs.values():
        close(r, "superseded")
        log(
            s,
            r.import_id,
            r.property_id,
            "Match superseded",
            "The pair no longer qualifies after a property edit or merge.",
            field="duplicate",
            old_value=r.related_id,
            rule_id=r.rule_id,
        )
        touched.update((r.property_id, r.related_id))
    return [props[i] for i in touched if i in props and (not initial or i in changed)]


def match_reason(pair):
    return (
        f"PROP-{pair['a']:04d} and PROP-{pair['b']:04d} scored {pair['score']:g} of 100. "
        "Review street, location and property details before consolidating."
    )


def process(s: Session, job: Job, mapping, source):
    from .reports import metrics

    parsed = parse_csv(job.payload, job.filename, mapping, source)
    normalized = [normalize(mapped) for _, mapped in parsed]
    job.stats = build_stats([row for row, _ in normalized])
    job.mapping = mapping
    sources = {d.get("source") or "Unknown" for d, _ in normalized}
    job.source = next(iter(sources)) if len(sources) == 1 else "Multiple sources"
    records = []
    for (raw, mapped), (data, changes) in zip(parsed, normalized):
        src = Raw(
            import_id=job.id, source_record_id=data.get("source_record_id"), raw=raw, mapped=mapped
        )
        p = Property(import_id=job.id, data=data, status="staging", corrections=len(changes))
        s.add_all([src, p])
        records.append((p, src, changes))
    s.flush()
    for p, src, changes in records:
        s.add(Link(property_id=p.id, original_id=p.id, raw_id=src.id, source=p.data.get("source")))
        source_column = mapping.get("source")
        supplied = src.raw.get(source_column)
        if source and source.strip() != "Unknown" and not (supplied or "").strip():
            log(
                s,
                job.id,
                p.id,
                "Assigned source",
                "Reviewer supplied the fallback source for an unlabeled row.",
                actor="Reviewer",
                field="source",
                old_value=supplied,
                new_value=src.mapped["source"],
                rule_id="import.fallback_source",
                approved=True,
            )
        for change in changes:
            log(s, job.id, p.id, "Auto-corrected", **change)
        for issue in validate(p.data, job.stats):
            add_issue(s, p, issue)
    props = sync_matches(s, {p.id for p, _, _ in records}, initial=True)
    refresh(s, props, initial=True)
    job.status = "completed"
    job.payload = None
    job.created_at = now()
    job.summary = metrics(s, job)
    log(
        s,
        job.id,
        None,
        "Confirmed import",
        f"Confirmed the field mapping for {job.filename}.",
        actor="Reviewer",
        field="mapping",
        new_value=mapping,
        approved=True,
    )
    log(
        s,
        job.id,
        None,
        "Import completed",
        f"Processed {len(records)} rows from {job.filename}.",
        new_value=len(records),
    )
    return job.summary


def recheck(s, p, previous, edits):
    if any(f not in EDITABLE for f in edits):
        raise ValueError("Edit only canonical property fields.")
    cleaned, changes = normalize({**p.data, **edits})
    stats = s.get(Job, p.import_id).stats
    issues = validate(cleaned, stats)
    old_issues = {r.rule_id: r for r in previous if r.property_id == p.id and not r.related_id}
    accepted = {
        (r.rule_id, str(r.original_value), r.explanation)
        for r in s.scalars(
            select(Review).where(Review.property_id == p.id, Review.resolution == "false_positive")
        )
    }
    for issue in issues:
        if (issue["rule_id"], str(issue["original_value"]), issue["explanation"]) in accepted:
            continue
        old = old_issues.pop(issue["rule_id"], None)
        if (
            old
            and old.original_value == issue["original_value"]
            and old.explanation == issue["explanation"]
        ):
            continue
        if old:
            close(old, "superseded")
        add_issue(s, p, issue)
    for old in old_issues.values():
        if old.status in UNSETTLED:
            close(old, "corrected")
    p.data = cleaned
    p.version += 1
    for change in changes:
        log(s, p.import_id, p.id, "Auto-corrected", **change)


def comparison(s, item):
    a, b = s.get(Property, item.related_id), s.get(Property, item.property_id)
    unsafe = defaultdict(set)
    for r in issues_for(s, (a.id, b.id)):
        if not r.related_id:
            unsafe[r.property_id].add(r.field)
    counts = dict(
        s.execute(
            select(Link.property_id, func.count())
            .where(Link.property_id.in_((a.id, b.id)))
            .group_by(Link.property_id)
        ).all()
    )
    left = {**a.data, "_mixed": counts.get(a.id, 0) > 1}
    right = {**b.data, "_mixed": counts.get(b.id, 0) > 1}
    return a, b, compare(left, right, unsafe[a.id], unsafe[b.id])


def apply_edits(s, p, edits, action, assisted=False, rule=None, merging=False, origins=None):
    if not edits and not merging:
        raise ValueError("Provide a new value.")
    for field, value in edits.items():
        if value is not None and (type(value) not in (str, int, float) or len(str(value)) > 1000):
            raise ValueError("Enter a valid property value.")
    before = p.data.copy()
    recheck(s, p, issues_for(s, [p.id]), edits)
    different = [k for k in edits if before.get(k) != p.data.get(k)]
    if not different and not merging:
        raise ValueError("The normalized value is unchanged. Enter a different value.")
    for field in different:
        reason = (origins or {}).get(field, "Reviewer confirmed the updated field.")
        log(
            s,
            p.import_id,
            p.id,
            action,
            reason,
            actor="Reviewer",
            field=field,
            old_value=before.get(field),
            new_value=p.data.get(field),
            rule_id=rule,
            approved=True,
            assisted=assisted,
        )


def merge(s, item, body):
    a, b, fields = comparison(s, item)
    if a.merged_into or b.merged_into or [a.version, b.version] != body.versions:
        raise ValueError("The comparison changed. Reopen it to review the latest values.")
    if set(body.values) - fields.keys():
        raise ValueError("The merge contains unrecognized fields.")
    edits = {}
    for name, info in fields.items():
        if info["conflict"] and info["choice"] is None and name not in body.values:
            raise ValueError(f"Select or enter a value for {name.replace('_', ' ')}.")
        edits[name] = body.values.get(name, info["value"])
    origins = {
        k: (
            f"Reviewer selected PROP-{b.id:04d} ({b.data.get('source')})."
            if str(v) == str(b.data.get(k))
            else "Reviewer entered a custom merge value."
        )
        for k, v in edits.items()
    }
    apply_edits(s, a, edits, "Merged value", body.assisted, item.rule_id, merging=True, origins=origins)
    for link in s.scalars(select(Link).where(Link.property_id == b.id)):
        link.property_id = a.id
        link.confidence = item.match["score"]
    for r in issues_for(s, [b.id]):
        if not r.related_id:
            close(r, "merged")
    close(item, "merge")
    b.merged_into = a.id
    b.status = "merged"
    b.version += 1
    for p in (a, b):
        log(
            s,
            item.import_id,
            p.id,
            "Merged records",
            f"Reviewer combined PROP-{b.id:04d} into PROP-{a.id:04d}. Both source rows retained.",
            actor="Reviewer",
            field="canonical_id",
            old_value=b.id,
            new_value=a.id,
            rule_id=item.rule_id,
            approved=True,
            assisted=body.assisted,
        )
    refresh(s, sync_matches(s, {a.id, b.id}))
    return a


def decide(s, r, body):
    action = body.action
    p = s.get(Property, r.property_id)
    if r.status not in OPEN or p.merged_into:
        raise ValueError("This review is already closed. Refresh for the latest decision.")
    if action == "defer":
        if r.status == "deferred":
            raise ValueError("This review has already been deferred.")
        r.status = "deferred"
        log(
            s,
            r.import_id,
            p.id,
            "Deferred",
            r.explanation,
            actor="Reviewer",
            field=r.field,
            old_value="pending",
            new_value="deferred",
            rule_id=r.rule_id,
            assisted=body.assisted,
        )
        return p
    if r.related_id:
        if action == "merge":
            return merge(s, r, body)
        if action != "separate":
            raise ValueError("Choose to merge or keep the properties separate.")
        a = s.get(Property, r.related_id)
        if body.versions is not None and [a.version, p.version] != body.versions:
            raise ValueError("The pair changed. Reopen the comparison to check the new evidence.")
        r.match = {**r.match, "identity": identity(a, p)}
        close(r, action)
        log(
            s,
            r.import_id,
            p.id,
            "Kept separate",
            r.explanation,
            actor="Reviewer",
            field="duplicate",
            old_value=r.related_id,
            rule_id=r.rule_id,
            approved=True,
            assisted=body.assisted,
        )
        refresh(s, [p, s.get(Property, r.related_id)])
        return p
    if action in ("approve", "edit"):
        value = r.suggested_value if action == "approve" else body.value
        if value is None or not str(value).strip():
            raise ValueError("Enter a value to resolve this issue.")
        close(r, action)
        apply_edits(
            s,
            p,
            {r.field: value},
            "Approved suggestion" if action == "approve" else "Edited value",
            body.assisted,
            r.rule_id,
        )
        if any(i.rule_id == r.rule_id for i in issues_for(s, [p.id])):
            raise ValueError("This value still triggers the same check. Verify it and try again.")
        refresh(s, sync_matches(s, {p.id}))
        return p
    if action not in ("reject", "false_positive"):
        raise ValueError("Unknown review action.")
    if action == "false_positive" and (
        r.category == "invalid" or r.penalty >= 15 or r.review_type == "Ambiguous date"
    ):
        raise ValueError("This check requires a correction or rejection.")
    close(r, action, "rejected" if action == "reject" else "resolved")
    log(
        s,
        r.import_id,
        p.id,
        "Rejected correction" if action == "reject" else "Accepted as reported",
        r.explanation,
        actor="Reviewer",
        field=r.field,
        old_value=r.original_value,
        new_value=p.data.get(r.field),
        rule_id=r.rule_id,
        approved=action != "reject",
        assisted=body.assisted,
    )
    p.version += 1
    refresh(s, [p])
    return p
