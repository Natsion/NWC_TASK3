"""HTTP surface for the local Verity workspace."""

import os
from contextlib import asynccontextmanager
from typing import Literal

from fastapi import FastAPI, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from . import assistance
from .db import ROOT, Audit, Job, Link, Property, Raw, Review, database, write_session
from .engine import RULES_CONFIG
from .ingest import MAX_BYTES, inspect_csv
from .matching import MATCH_RULES, SOURCE_PRIORITIES, WEIGHTS
from .reports import columns, csv_data, export_counts, metrics, public_job
from .workflow import (
    OPEN,
    apply_edits,
    comparison,
    decide,
    log,
    process,
    refresh,
    sync_matches,
)


class HumanAction(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    reviewer: str = Field("Reviewer", max_length=64)

    @field_validator("reviewer")
    @classmethod
    def reviewer_label(cls, name):
        name = " ".join(name.split())
        if not name or name.casefold() == "verity":
            raise ValueError("Use a reviewer name distinct from the Verity engine.")
        return name


class Confirm(HumanAction):
    mapping: dict[str, str] | None = None
    source: str | None = Field(None, max_length=150)


class Edit(HumanAction):
    values: dict[str, str | int | float | None]
    version: int


class Decision(HumanAction):
    action: Literal["approve", "reject", "edit", "merge", "separate", "defer", "false_positive"]
    value: str | float | int | None = None
    values: dict[str, str | int | float | None] = Field(default_factory=dict)
    versions: list[int] | None = None
    assisted: bool = False


def get(s, table, key):
    item = s.get(table, key)
    if item is None:
        raise HTTPException(404, "This item does not exist.")
    return item


def review_data(item, properties):
    return {
        **columns(item),
        "property": properties[item.property_id],
        "related": properties.get(item.related_id),
    }


def get_history(s, page=1, q="", action="", actor="", date="", size=25):
    address = Property.data["address"].as_string()
    statement = select(Audit, address).outerjoin(Property, Property.id == Audit.property_id)
    if q.strip():
        term = q.strip().upper().removeprefix("PROP-")
        filters = [
            address.icontains(term, autoescape=True),
            Property.data["id"].as_string().icontains(term, autoescape=True),
        ]
        if term.isdecimal() and len(term) < 15:
            filters.append(Audit.property_id == int(term))
        statement = statement.where(or_(*filters))
    for key, value in ((Audit.actor, actor), (Audit.action, action)):
        if value:
            statement = statement.where(key == value)
    if date:
        statement = statement.where(Audit.created_at.startswith(date, autoescape=True))
    total = s.scalar(select(func.count()).select_from(statement.subquery()))
    rows = s.execute(statement.order_by(Audit.id.desc()).limit(size).offset((page - 1) * size))
    return {
        "items": [{**columns(event), "address": addr} for event, addr in rows],
        "total": total,
        "actors": list(s.scalars(select(Audit.actor).distinct().order_by(Audit.actor))),
        "actions": list(s.scalars(select(Audit.action).distinct().order_by(Audit.action))),
    }


def create_app(url=None):
    @asynccontextmanager
    async def lifespan(app):
        app.state.engine = database(url)
        try:
            yield
        finally:
            app.state.engine.dispose()

    app = FastAPI(title="Verity", lifespan=lifespan)

    allowed_origins = [
        origin.strip()
        for origin in os.getenv("VERITY_ALLOWED_ORIGINS", "").split(",")
        if origin.strip()
    ]
    if allowed_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=allowed_origins,
            allow_credentials=True,
            allow_methods=["*"],
            allow_headers=["*"],
        )

    @app.exception_handler(ValueError)
    async def invalid_input(request: Request, exc: ValueError):
        return JSONResponse({"detail": str(exc)}, status_code=400)

    @app.post("/api/imports/preview")
    def preview(file: UploadFile):
        payload = file.file.read(MAX_BYTES + 1)
        filename = (file.filename or "").replace("\\", "/").split("/")[-1]
        result = inspect_csv(payload, filename)
        with write_session(app.state.engine) as s:
            job = Job(
                filename=filename,
                payload=payload,
                record_count=result["count"],
                mapping=result["mapping"],
            )
            s.add(job)
            s.flush()
            return {**result, "id": job.id, "filename": filename}

    @app.delete("/api/imports/{key}")
    def cancel(key: int):
        with write_session(app.state.engine) as s:
            job = get(s, Job, key)
            if job.status != "staging":
                raise HTTPException(409, "Only unconfirmed uploads can be cancelled.")
            job.status, job.payload = "cancelled", None
        return {"cancelled": True}

    @app.post("/api/imports/{key}/confirm")
    def confirm(key: int, body: Confirm | None = None):
        body = body or Confirm()
        try:
            with write_session(app.state.engine) as s:
                s.info["reviewer"] = body.reviewer
                job = get(s, Job, key)
                if job.status != "staging":
                    raise HTTPException(409, "This upload is no longer in staging.")
                process(s, job, job.mapping if body.mapping is None else body.mapping, body.source)
                result = public_job(job)
        except HTTPException:
            raise
        except Exception as error:
            with write_session(app.state.engine) as s:
                failed = get(s, Job, key)
                if failed.status == "staging":
                    failed.status, failed.payload = "failed", None
                    failed.error = (
                        str(error)
                        if isinstance(error, ValueError)
                        else "Processing failed. No rows promoted."
                    )
                    log(s, key, None, "Import failed", failed.error)
            raise
        m = result["summary"]
        result["assistance"] = assistance.explain(
            "import",
            {k: m[k] for k in ("total", "clean", "review", "rejected", "fixes", "found", "groups")},
            f"Verity standardized {m['fixes']:,} fields across {m['corrected']:,} rows. "
            f"{m['clean']:,} records cleared all checks. {m['review']:,} need review and "
            f"{m['rejected']:,} were quarantined. No properties were merged automatically.",
        )
        return result

    @app.get("/api/dashboard")
    def dashboard(import_id: int | None = None):
        with Session(app.state.engine) as s:
            jobs = list(
                s.scalars(
                    select(Job)
                    .where(Job.status.in_(("completed", "failed")))
                    .order_by(Job.created_at.desc(), Job.id.desc())
                )
            )
            history = [public_job(j) for j in jobs]
            latest = next(
                (
                    j
                    for j in jobs
                    if j.status == "completed" and (import_id is None or import_id == j.id)
                ),
                None,
            )
            counts = dict(
                s.execute(
                    select(Review.category, func.count())
                    .where(Review.status.in_(OPEN))
                    .group_by(Review.category)
                ).all()
            )
            return {
                "latest": public_job(latest) if latest else None,
                "imports": history,
                "metrics": metrics(s, latest) if latest else {},
                "pending": sum(counts.values()),
                "pairs": counts.get("duplicate", 0),
                "activity": get_history(s, size=6)["items"],
                "exports": export_counts(s),
                "ai": assistance.enabled(),
            }

    @app.get("/api/imports/{key}/corrections")
    def corrections(key: int):
        with Session(app.state.engine) as s:
            job = get(s, Job, key)
            if job.status != "completed":
                raise HTTPException(409, "This import has not completed.")
            # Later manual edits can trigger normalization too. Only count the initial transaction.
            end = s.scalar(select(Audit.id).where(
                Audit.import_id == key, Audit.action == "Import completed"
            ))
            query = (
                select(Audit.id, Audit.property_id, Audit.field, Audit.old_value,
                       Audit.new_value, Audit.reason, Raw.source_record_id,
                       Raw.mapped["id"].as_string().label("external_id"),
                       Raw.mapped["address"].as_string().label("address"))
                .join(Link, Link.original_id == Audit.property_id)
                .join(Raw, Raw.id == Link.raw_id)
                .where(Audit.import_id == key, Audit.action == "Auto-corrected", Audit.id < end)
                .order_by(Audit.id)
            )
            return [dict(row) for row in s.execute(query).mappings()]

    @app.get("/api/rules")
    def rules():
        return {
            "validation": RULES_CONFIG,
            "matching": MATCH_RULES,
            "priorities": SOURCE_PRIORITIES,
            "weights": WEIGHTS,
            "ai": assistance.enabled(),
        }

    @app.get("/api/properties")
    def properties():
        with Session(app.state.engine) as s:
            return [columns(p) for p in s.scalars(select(Property).order_by(Property.id))]

    @app.get("/api/properties/{key}")
    def property_details(key: int):
        with Session(app.state.engine) as s:
            p = get(s, Property, key)
            links = list(
                s.execute(
                    select(Link, Raw, Job.filename)
                    .join(Raw, Raw.id == Link.raw_id)
                    .join(Job, Job.id == Raw.import_id)
                    .where(or_(Link.property_id == key, Link.original_id == key))
                    .order_by(Link.id)
                )
            )
            ids = {key} | {link.original_id for link, _, _ in links}
            history = s.scalars(
                select(Audit).where(Audit.property_id.in_(ids)).order_by(Audit.id.desc())
            )
            items = s.scalars(
                select(Review)
                .where(or_(Review.property_id.in_(ids), Review.related_id.in_(ids)))
                .order_by(Review.id.desc())
            )
            return {
                **columns(p),
                "reviews": [columns(r) for r in items],
                "history": [columns(a) for a in history],
                "sources": [
                    {
                        **columns(link),
                        "raw": raw.raw,
                        "mapped": raw.mapped,
                        "filename": name,
                        "import_id": raw.import_id,
                    }
                    for link, raw, name in links
                ],
            }

    @app.post("/api/properties/{key}")
    def update_property(key: int, body: Edit):
        with write_session(app.state.engine) as s:
            s.info["reviewer"] = body.reviewer
            p = get(s, Property, key)
            if p.merged_into or p.version != body.version:
                raise HTTPException(409, "This property has changed. Refresh before editing.")
            apply_edits(s, p, body.values, "Edited value")
            refresh(s, sync_matches(s, {key}))
            s.flush()
            return columns(p)

    @app.get("/api/reviews")
    def reviews():
        with Session(app.state.engine) as s:
            props = {p.id: columns(p) for p in s.scalars(select(Property))}
            return [review_data(r, props) for r in s.scalars(select(Review).order_by(Review.id))]

    @app.get("/api/reviews/{key}")
    def review_details(key: int):
        with Session(app.state.engine) as s:
            r = get(s, Review, key)
            props = {k: columns(get(s, Property, k)) for k in (r.property_id, r.related_id) if k}
            result = review_data(r, props)
            evidence = {"check": r.rule_id, "type": r.review_type, "severity": r.severity}
            if r.related_id:
                a, b, fields = comparison(s, r)
                result["comparison"] = fields
                raw = dict(
                    s.execute(
                        select(Link.original_id, Raw.raw)
                        .join(Raw, Raw.id == Link.raw_id)
                        .where(Link.original_id.in_((a.id, b.id)))
                    ).all()
                )
                result["originals"] = {"a": raw[a.id], "b": raw[b.id]}
                evidence["signals"] = {v["signal"]: v["points"] for v in r.match["evidence"]}
                conflicts = [field for field, info in fields.items() if info["conflict"]]
                evidence["conflicts"] = conflicts
                evidence["field_guidance"] = {name: fields[name]["reason"] for name in conflicts}
                fallback = (
                    "Verify differences in "
                    + ", ".join(conflicts).replace("_", " ")
                    + " against the original records."
                    if conflicts
                    else "These records agree on all comparable fields. Verify the original listings before merging."
                )
            else:
                if type(r.original_value) in (int, float):
                    evidence["observed"] = r.original_value
                evidence["rule"] = (
                    r.explanation if r.rule_id != "conflict.zip_code" else "ZIP varies by city"
                )
                fallback = r.explanation
            result["assistance"] = assistance.explain(
                "duplicate" if r.related_id else "review", evidence, fallback
            )
            return result

    @app.post("/api/reviews/{key}")
    def decision(key: int, body: Decision):
        with write_session(app.state.engine) as s:
            s.info["reviewer"] = body.reviewer
            p = decide(s, get(s, Review, key), body)
            s.flush()
            return columns(p)

    @app.get("/api/audit")
    def history(
        page: int = Query(1, ge=1), q: str = "", action: str = "", actor: str = "", date: str = ""
    ):
        with Session(app.state.engine) as s:
            return get_history(s, page, q, action, actor, date)

    @app.get("/api/export/{kind}")
    def export(kind: str):
        with Session(app.state.engine) as s:
            output = csv_data(s, kind)
        return Response(
            output,
            media_type="text/csv",
            headers={
                "Content-Disposition": f'attachment; filename="verity-{kind}.csv"',
                "Cache-Control": "no-store",
            },
        )

    @app.get("/api/health")
    def health():
        with Session(app.state.engine) as s:
            s.execute(select(1))
        return {"status": "ok"}

    dist = ROOT / "dist"
    if (dist / "assets").is_dir():
        app.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")

    @app.get("/{route:path}", include_in_schema=False)
    def index(route: str):
        if route.startswith("api/") or not (dist / "index.html").exists():
            raise HTTPException(
                404, "Build the frontend with npm run build or use the Vite dev server."
            )
        return FileResponse(dist / "index.html")

    return app


app = create_app()
