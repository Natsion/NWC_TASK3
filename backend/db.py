"""SQLite storage. A write transaction takes a reservation before it reads decisions."""

import os
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path

from sqlalchemy import (
    JSON,
    Boolean,
    Column,
    Float,
    ForeignKey,
    Integer,
    LargeBinary,
    String,
    create_engine,
    event,
)
from sqlalchemy.orm import Session, declarative_base, deferred

ROOT = Path(__file__).resolve().parents[1]
Base = declarative_base()


def now():
    return datetime.now(UTC).isoformat(timespec="milliseconds")


class Job(Base):
    __tablename__ = "imports"
    id = Column(Integer, primary_key=True)
    filename = Column(String, nullable=False)
    created_at = Column(String, default=now)
    source = Column(String)
    status = Column(String, default="staging", index=True)
    record_count = Column(Integer, nullable=False)
    payload = deferred(Column(LargeBinary))
    mapping = Column(JSON)
    stats = Column(JSON)
    summary = Column(JSON)
    error = Column(String)


class Raw(Base):
    __tablename__ = "raw_records"
    id = Column(Integer, primary_key=True)
    import_id = Column(ForeignKey("imports.id"), nullable=False, index=True)
    source_record_id = Column(String)
    raw = Column(JSON, nullable=False)
    mapped = Column(JSON, nullable=False)
    created_at = Column(String, default=now)


class Property(Base):
    __tablename__ = "properties"
    id = Column(Integer, primary_key=True)
    import_id = Column(ForeignKey("imports.id"), nullable=False, index=True)
    data = Column(JSON, nullable=False)
    score = Column(Integer, default=100)
    before = Column(Integer, default=100)
    corrections = Column(Integer, default=0)
    status = Column(String, index=True)
    merged_into = Column(ForeignKey("properties.id"), index=True)
    created_at = Column(String, default=now)
    updated_at = Column(String, default=now, onupdate=now)
    version = Column(Integer, default=1, nullable=False)


class Link(Base):
    __tablename__ = "property_sources"
    id = Column(Integer, primary_key=True)
    property_id = Column(ForeignKey("properties.id"), nullable=False, index=True)
    original_id = Column(ForeignKey("properties.id"), nullable=False)
    raw_id = Column(ForeignKey("raw_records.id"), unique=True, nullable=False)
    source = Column(String)
    confidence = Column(Float)


class Review(Base):
    """An issue and its human decision share a single lifecycle."""

    __tablename__ = "review_items"
    id = Column(Integer, primary_key=True)
    import_id = Column(ForeignKey("imports.id"), nullable=False, index=True)
    property_id = Column(ForeignKey("properties.id"), nullable=False, index=True)
    related_id = Column(ForeignKey("properties.id"), index=True)
    rule_id = Column(String, nullable=False)
    field = Column(String, nullable=False)
    severity = Column(String, nullable=False)
    category = Column(String, nullable=False)
    review_type = Column(String, nullable=False)
    original_value = Column(JSON)
    suggested_value = Column(JSON)
    penalty = Column(Integer)
    explanation = Column(String, nullable=False)
    match = Column(JSON)
    status = Column(String, index=True, default="pending")
    created_at = Column(String, default=now)
    resolved_at = Column(String)
    resolution = Column(String)


class Audit(Base):
    __tablename__ = "audit_events"
    id = Column(Integer, primary_key=True)
    import_id = Column(ForeignKey("imports.id"), index=True)
    property_id = Column(ForeignKey("properties.id"), index=True)
    created_at = Column(String, default=now, index=True)
    actor = Column(String, nullable=False)
    action = Column(String, nullable=False)
    field = Column(String)
    old_value = Column(JSON)
    new_value = Column(JSON)
    reason = Column(String, nullable=False)
    rule_id = Column(String)
    ai_assisted = Column(Boolean, default=False)
    human_approved = Column(Boolean, default=False)


def database(url=None):
    engine = create_engine(
        url or os.getenv("VERITY_DATABASE_URL") or f"sqlite:///{ROOT / 'verity.sqlite3'}",
        connect_args={"check_same_thread": False, "timeout": 45},
    )

    @event.listens_for(engine, "connect")
    def sqlite_config(conn, _):
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("PRAGMA busy_timeout=45000")

    with engine.begin() as conn:
        version = conn.exec_driver_sql("PRAGMA user_version").scalar()
        if version > 1:
            raise RuntimeError("Database is newer than this version of Verity.")
        Base.metadata.create_all(conn)
        for action in ("DELETE", "UPDATE"):
            conn.exec_driver_sql(f"""CREATE TRIGGER IF NOT EXISTS audit_no_{action}
                BEFORE {action} ON audit_events
                BEGIN SELECT RAISE(ABORT, 'Audit history is append-only'); END""")
        conn.exec_driver_sql("PRAGMA user_version=1")
    return engine


@contextmanager
def write_session(engine):
    session = Session(engine, expire_on_commit=False)
    try:
        session.connection().exec_driver_sql("BEGIN IMMEDIATE")
        yield session
        session.commit()
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()
