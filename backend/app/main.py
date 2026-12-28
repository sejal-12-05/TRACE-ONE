from __future__ import annotations

import csv
import io
import json
import math
import os
import secrets
import sqlite3
import statistics
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from uuid import uuid4

from fastapi import Depends, FastAPI, Header, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import select

from .database import Base, FollowUpTaskRecord, InvestigationRecord, SessionLocal, engine

ROOT = Path(__file__).resolve().parents[1]
DB_PATH = ROOT / "trace_one.sqlite"
NOW = datetime.now(timezone.utc).replace(microsecond=0)
EVIDENCE_FIELD_COUNT = 4
RELATIONSHIP_CANDIDATE_THRESHOLD = 0.82


def current_time() -> datetime:
    return datetime.now(timezone.utc).replace(microsecond=0)


def missing_evidence_fields(record: dict[str, Any]) -> set[str]:
    fields = set(record.get("missing_fields", []))
    if record.get("follow_up") != "Complete":
        fields.add("follow_up")
    return fields


def evidence_completeness(record: dict[str, Any]) -> float:
    missing_count = min(len(missing_evidence_fields(record)), EVIDENCE_FIELD_COUNT)
    return 1 - missing_count / EVIDENCE_FIELD_COUNT


def timestamp_is_future(timestamp: str | None) -> bool:
    return bool(timestamp and datetime.fromisoformat(timestamp) > current_time())


def public_record(record: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in record.items() if key != "ground_truth_group"}


@asynccontextmanager
async def lifespan(_: FastAPI):
    init_db()
    yield


app = FastAPI(
    title="TRACE-ONE API",
    description="Synthetic One Health evidence-linking research prototype",
    lifespan=lifespan,
)

DEFAULT_CORS_ORIGINS = (
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:5174",
    "http://127.0.0.1:5174",
)


def parse_cors_origins(value: str | None) -> list[str]:
    if value is None:
        return list(DEFAULT_CORS_ORIGINS)
    return [origin.strip().rstrip("/") for origin in value.split(",") if origin.strip()]


def require_write_token(authorization: str | None = Header(default=None)) -> None:
    expected = os.getenv("TRACE_ONE_WRITE_TOKEN")
    if not expected:
        raise HTTPException(503, "Write access is not configured on this server.")
    if len(expected) < 32:
        raise HTTPException(503, "Write access token must be at least 32 characters.")

    scheme, separator, supplied = (authorization or "").partition(" ")
    if (
        scheme.lower() != "bearer"
        or not separator
        or not supplied
        or not secrets.compare_digest(supplied.encode("utf-8"), expected.encode("utf-8"))
    ):
        raise HTTPException(
            401,
            "A valid bearer token is required for write operations.",
            headers={"WWW-Authenticate": "Bearer"},
        )


app.add_middleware(
    CORSMiddleware,
    allow_origins=parse_cors_origins(os.getenv("CORS_ORIGINS")),
    allow_methods=["*"],
    allow_headers=["*"],
)


def connect() -> sqlite3.Connection:
    db = sqlite3.connect(DB_PATH)
    db.row_factory = sqlite3.Row
    return db


def seed_records() -> list[dict[str, Any]]:
    regions = [
        ("Punjab", 30.90, 75.85), ("Haryana", 29.06, 76.08), ("Rajasthan", 26.91, 75.79),
        ("Uttar Pradesh", 26.85, 80.95), ("Madhya Pradesh", 23.26, 77.41), ("Gujarat", 22.30, 70.80),
        ("Maharashtra", 19.07, 72.88), ("Karnataka", 12.97, 77.59), ("Kerala", 10.85, 76.27),
        ("Tamil Nadu", 13.08, 80.27), ("Assam", 26.14, 91.74), ("West Bengal", 22.57, 88.36),
    ]
    categories = ["Animal Health", "Human Health", "Environmental Health"]
    source_types = ["Veterinary network", "Healthcare facility", "Water laboratory", "Community report"]
    records: list[dict[str, Any]] = []
    for group in range(8):
        state, lat, lon = regions[group % len(regions)]
        base = NOW - timedelta(days=group * 2 + 1)
        for offset, category in enumerate(categories):
            idx = len(records) + 1
            missing: list[str] = []
            if idx % 7 == 0:
                missing.append("follow_up")
            if idx % 11 == 0:
                missing.append("source_detail")
            if idx % 13 == 0:
                missing.append("location_precision")
            observed = base + timedelta(hours=offset * 17)
            reported = observed + timedelta(hours=8 + (idx % 5) * 11)
            records.append({
                "id": f"R-{idx:03d}", "event_id": f"EV-{group + 1:02d}", "cluster_id": f"CL-{group + 1:02d}",
                "category": category, "observation_type": ["livestock observation", "aggregated health signal", "water sample"][offset],
                "latitude": round(lat + (offset - 1) * 0.075, 4), "longitude": round(lon + (offset - 1) * 0.085, 4),
                "location": state, "observed_at": observed.isoformat(), "reported_at": reported.isoformat(),
                "source_type": source_types[offset], "source_reliability": [0.82, 0.78, 0.9][offset],
                "follow_up": "Missing" if "follow_up" in missing else ("Complete" if idx % 4 else "Pending"),
                "missing_fields": missing, "investigation_status": ["Open", "Under Review", "Escalated", "Closed"][idx % 4],
                "ground_truth_group": f"GT-{group + 1:02d}", "synthetic": True,
            })
    # Add clearly labelled unrelated records to test false-positive handling.
    for index, (state, lat, lon) in enumerate(regions[8:], start=25):
        observed = NOW - timedelta(days=index * 3)
        records.append({
            "id": f"R-{index:03d}", "event_id": f"EV-U{index:02d}", "cluster_id": None,
            "category": categories[index % 3], "observation_type": "independent synthetic observation",
            "latitude": lat, "longitude": lon, "location": state, "observed_at": observed.isoformat(),
            "reported_at": (observed + timedelta(days=2)).isoformat(), "source_type": source_types[index % 4],
            "source_reliability": 0.72, "follow_up": "Missing" if index % 2 else "Complete",
            "missing_fields": ["follow_up"] if index % 2 else [], "investigation_status": "Open",
            "ground_truth_group": None, "synthetic": True,
        })
    for index, group in enumerate((0, 2, 4, 6), start=29):
        source = records[group * 3]
        observed = datetime.fromisoformat(source["observed_at"]) + timedelta(hours=2)
        records.append({
            "id": f"R-{index:03d}", "event_id": f"EV-N{index:02d}", "cluster_id": None,
            "category": "Environmental Health", "observation_type": "unrelated nearby test observation",
            "latitude": round(source["latitude"] + 0.025, 4), "longitude": round(source["longitude"] + 0.025, 4),
            "location": f"{source['location']} adjacent test zone", "observed_at": observed.isoformat(),
            "reported_at": (observed + timedelta(hours=36)).isoformat(), "source_type": "Unverified synthetic feed",
            "source_reliability": 0.08, "follow_up": "Missing",
            "missing_fields": ["follow_up", "source_detail", "location_precision"],
            "investigation_status": "Open", "ground_truth_group": None, "synthetic": True,
        })
    # A deliberate near-duplicate supports the data-quality workflow.
    duplicate = dict(records[0])
    duplicate.update({"id": "R-033", "event_id": "EV-DUP", "observation_type": "possible duplicate report"})
    records.append(duplicate)
    return records


def init_db() -> None:
    Base.metadata.create_all(bind=engine)
    with connect() as db:
        if db.execute("SELECT COUNT(*) FROM reports").fetchone()[0] == 0:
            for record in seed_records():
                db.execute(
                    "INSERT INTO reports(id,event_id,category,payload) VALUES(?,?,?,?)",
                    (record["id"], record["event_id"], record["category"], json.dumps(record)),
                )
        if db.execute("SELECT COUNT(*) FROM investigations").fetchone()[0] == 0:
            records = seed_records()
            for index in range(1, 13):
                record = records[(index - 1) * 2]
                created = NOW - timedelta(hours=18 * index)
                status = ["Open", "Under Review", "Escalated", "Closed"][index % 4]
                history = []
                if status in {"Escalated", "Closed"}:
                    changed_at = created + timedelta(hours=6 if status == "Escalated" else 24)
                    history.append({"at": changed_at.isoformat(), "changes": [f"Status changed to {status}"]})
                db.execute(
                    "INSERT INTO investigations VALUES(?,?,?,?,?,?,?,?,?)",
                    (f"INV-{index:03d}", record["event_id"], record["location"], status,
                     ["Routine", "Elevated", "High", "Critical"][index % 4], created.isoformat(),
                     [48, 72, 96][index % 3], "", json.dumps(history)),
                )


def records() -> list[dict[str, Any]]:
    init_db()
    with connect() as db:
        return [json.loads(row["payload"]) for row in db.execute("SELECT payload FROM reports ORDER BY id")]


def distance_km(a: dict[str, Any], b: dict[str, Any]) -> float:
    lat1, lat2 = math.radians(a["latitude"]), math.radians(b["latitude"])
    dlat = lat2 - lat1
    dlon = math.radians(b["longitude"] - a["longitude"])
    hav = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
    return 6371 * 2 * math.asin(math.sqrt(hav))


def score_pair(a: dict[str, Any], b: dict[str, Any]) -> dict[str, Any]:
    hours = abs((datetime.fromisoformat(a["observed_at"]) - datetime.fromisoformat(b["observed_at"])).total_seconds()) / 3600
    distance = distance_km(a, b)
    temporal = max(0.0, 1 - hours / 168)
    geographic = max(0.0, 1 - distance / 120)
    shared = 1.0 if a["location"] == b["location"] else 0.0
    completeness = (evidence_completeness(a) + evidence_completeness(b)) / 2
    reliability = (a["source_reliability"] + b["source_reliability"]) / 2
    baseline = 0.55 * temporal + 0.45 * geographic
    score = 0.38 * temporal + 0.32 * geographic + 0.12 * shared + 0.10 * reliability + 0.08 * completeness
    evidence_gaps = sorted(missing_evidence_fields(a) | missing_evidence_fields(b))
    reasons = ["Observations are geographically close" if distance < 120 else "Observations are geographically distant"]
    reasons.append("Observation times are within the review window" if hours < 168 else "Observation times are outside the review window")
    if shared:
        reasons.append(f"Both reports are from {a['location']}")
    if evidence_gaps:
        reasons.append("Evidence gaps reduce observability; missingness is not evidence of increased risk")
    return {
        "source": a["id"], "target": b["id"], "score": round(score, 3), "baseline_score": round(baseline, 3),
        "temporal_similarity": round(temporal, 3), "geographic_similarity": round(geographic, 3),
        "source_reliability": round(reliability, 3), "evidence_completeness": round(completeness, 3),
        "distance_km": round(distance, 1), "shared_attributes": [a["location"]] if shared else [],
        "missing_evidence": evidence_gaps, "explanation": reasons,
        "status": "Suggested relationship",
    }


def relationships() -> list[dict[str, Any]]:
    data = records()
    output = []
    for i, first in enumerate(data):
        for second in data[i + 1:]:
            link = score_pair(first, second)
            if link["score"] >= RELATIONSHIP_CANDIDATE_THRESHOLD:
                output.append(link)
    return sorted(output, key=lambda item: item["score"], reverse=True)


class InvestigationUpdate(BaseModel):
    status: str | None = None
    priority: str | None = None
    sla_hours: int | None = Field(default=None, ge=1, le=720)
    note: str | None = Field(default=None, max_length=1000)


class ReportCreate(BaseModel):
    category: str
    location: str = Field(min_length=2, max_length=80)
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    observation_type: str = Field(min_length=3, max_length=120)
    source_type: str = Field(min_length=2, max_length=100)


class SimulationRequest(BaseModel):
    missing_follow_up_percent: int = Field(default=40, ge=0, le=100)
    reporting_delay_hours: int = Field(default=0, ge=0, le=720)
    duplicate_frequency_percent: int = Field(default=0, ge=0, le=100)
    location_precision_km: int = Field(default=0, ge=0, le=500)
    unrelated_nearby_events: int = Field(default=0, ge=0, le=100)


@app.get("/api/health")
def health() -> dict[str, str]:
    init_db()
    return {"status": "online", "dataset": "synthetic demonstration data"}


@app.get("/api/events")
def get_events(category: str | None = None, location: str | None = None, search: str | None = None) -> list[dict[str, Any]]:
    data = records()
    if category:
        data = [item for item in data if item["category"] == category]
    if location:
        data = [item for item in data if item["location"] == location]
    if search:
        needle = search.casefold()
        data = [item for item in data if needle in (item["id"] + item["location"] + item["category"]).casefold()]
    return [public_record(item) for item in data]


@app.post("/api/reports", status_code=201, dependencies=[Depends(require_write_token)])
def create_report(report: ReportCreate) -> dict[str, Any]:
    categories = {"Animal Health", "Human Health", "Environmental Health"}
    if report.category not in categories:
        raise HTTPException(422, "Category must be Animal Health, Human Health, or Environmental Health.")
    init_db()
    with connect() as db:
        number = db.execute("SELECT COUNT(*) FROM reports").fetchone()[0] + 1
        created_at = current_time()
        report_id = f"R-{number:03d}"
        record = {
            "id": report_id, "event_id": f"EV-N{number:02d}", "cluster_id": None,
            "category": report.category, "observation_type": report.observation_type,
            "latitude": report.latitude, "longitude": report.longitude, "location": report.location,
            "observed_at": created_at.isoformat(), "reported_at": created_at.isoformat(),
            "source_type": report.source_type, "source_reliability": 0.65,
            "follow_up": "Pending", "missing_fields": ["follow_up"],
            "investigation_status": "Open", "ground_truth_group": None, "synthetic": True,
        }
        db.execute("INSERT INTO reports(id,event_id,category,payload) VALUES(?,?,?,?)",
                   (report_id, record["event_id"], record["category"], json.dumps(record)))
        db.execute(
            "INSERT INTO investigations(id,event_id,location,status,priority,created_at,sla_hours,notes,history) VALUES(?,?,?,?,?,?,?,?,?)",
            (f"INV-N{number:03d}", record["event_id"], record["location"], "Open", "Elevated",
             created_at.isoformat(), 48, "Created with report; follow-up required.", json.dumps([{
                 "at": created_at.isoformat(), "changes": ["Investigation created from new report"]
             }])),
        )
    return public_record(record)


@app.get("/api/dashboard")
def dashboard() -> dict[str, Any]:
    data = records()
    links = relationships()
    investigations = get_investigations()
    open_items = [item for item in investigations if item["status"] != "Closed"]
    overdue = [
        item for item in open_items
        if (current_time() - datetime.fromisoformat(item["created_at"])).total_seconds() > item["sla_hours"] * 3600
    ]
    missing = sum(1 for item in data if item["follow_up"] != "Complete")
    by_state: dict[str, int] = {}
    report_days: dict[str, int] = {}
    link_days: dict[str, int] = {}
    by_id = {item["id"]: item for item in data}
    for item in data:
        by_state[item["location"]] = by_state.get(item["location"], 0) + 1
        day = datetime.fromisoformat(item["observed_at"]).date().isoformat()
        report_days[day] = report_days.get(day, 0) + 1
    for link in links:
        day = datetime.fromisoformat(by_id[link["source"]]["observed_at"]).date().isoformat()
        link_days[day] = link_days.get(day, 0) + 1
    activity = []
    today = current_time().date()
    for offset in range(9, -1, -1):
        day = (today - timedelta(days=offset)).isoformat()
        activity.append({"day": day, "reports": report_days.get(day, 0), "linked": link_days.get(day, 0)})
    return {
        "metrics": {
            "total_reports": len(data), "linked_clusters": len({item["cluster_id"] for item in data if item["cluster_id"]}),
            "open_investigations": len(open_items), "overdue_investigations": len(overdue),
            "evidence_completeness": round(100 * sum(evidence_completeness(item) for item in data) / max(1, len(data))),
            "sla_compliance": round(100 * (1 - len(overdue) / max(1, len(open_items)))),
            "missing_follow_ups": missing, "suggested_links": len(links),
        },
        "events": [public_record(item) for item in data], "relationships": links[:80], "investigations": investigations, "activity": activity,
        "regional_counts": [{"name": state, "count": count} for state, count in sorted(by_state.items(), key=lambda pair: pair[1], reverse=True)],
        "recent_alerts": [
            {"id": item["id"], "message": f"{item['location']}: follow-up is {item['follow_up'].lower()}", "level": "warning"}
            for item in data if item["follow_up"] != "Complete"
        ][:6],
    }


@app.get("/api/relationships")
def get_relationships() -> list[dict[str, Any]]:
    return relationships()


@app.get("/api/missing")
def get_missing() -> list[dict[str, Any]]:
    data = records()
    task_assignments = sync_follow_up_tasks(data)
    missing: list[dict[str, Any]] = []
    for item in data:
        for field in sorted(missing_evidence_fields(item)):
            work_item_id = f"EVIDENCE:{item['id']}:{field}"
            task = task_assignments[work_item_id]
            missing.append({
                "work_item_id": work_item_id, "work_item_type": "Evidence gap",
                "record_id": item["id"], "event_id": item["event_id"], "field_key": field,
                "field": field.replace("_", " ").title(),
                "category": item["category"], "location": item["location"], "reported_at": item["reported_at"],
                "reported_at_future": timestamp_is_future(item["reported_at"]),
                "status": item["investigation_status"], "is_active": item["investigation_status"] != "Closed",
                "priority": "High" if field == "follow_up" else "Elevated",
                "task_id": task["task_id"], "task_assignment": task["assignment_type"],
                "linked_investigation_id": task["linked_investigation_id"],
                "action": f"Verify {field.replace('_', ' ')} with the reporting source",
            })
    return missing


def sync_follow_up_tasks(data: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    with connect() as db:
        investigations = db.execute(
            "SELECT id,event_id,status FROM investigations ORDER BY created_at DESC"
        ).fetchall()
        active_investigations: dict[str, str] = {}
        for item in investigations:
            if item["status"] != "Closed":
                active_investigations.setdefault(item["event_id"], item["id"])
        existing_tasks = {
            row["work_item_id"]: dict(row)
            for row in db.execute("SELECT * FROM follow_up_tasks")
        }
        assignments: dict[str, dict[str, Any]] = {}
        expected_ids: set[str] = set()
        now = current_time().isoformat()
        for record in data:
            status = record["investigation_status"]
            for field in sorted(missing_evidence_fields(record)):
                work_item_id = f"EVIDENCE:{record['id']}:{field}"
                expected_ids.add(work_item_id)
                previous = existing_tasks.get(work_item_id)
                linked_investigation_id = (
                    active_investigations.get(record["event_id"]) if status != "Closed" else None
                )
                if status == "Closed":
                    task_id = None
                    assignment_type = "closed"
                elif linked_investigation_id:
                    task_id = linked_investigation_id
                    assignment_type = "investigation"
                elif previous and previous["assignment_type"] == "task" and previous["task_id"]:
                    task_id = previous["task_id"]
                    assignment_type = "task"
                else:
                    task_id = f"FT-{record['id']}-{field.upper()}"
                    assignment_type = "task"
                priority = "High" if field == "follow_up" else "Elevated"
                db.execute(
                    """INSERT INTO follow_up_tasks
                       (work_item_id,task_id,record_id,event_id,field,status,priority,assignment_type,
                        linked_investigation_id,created_at,updated_at)
                       VALUES(?,?,?,?,?,?,?,?,?,?,?)
                       ON CONFLICT(work_item_id) DO UPDATE SET
                         task_id=excluded.task_id,status=excluded.status,priority=excluded.priority,
                         assignment_type=excluded.assignment_type,
                         linked_investigation_id=excluded.linked_investigation_id,updated_at=excluded.updated_at""",
                    (work_item_id, task_id, record["id"], record["event_id"], field, status,
                     priority, assignment_type, linked_investigation_id, now, now),
                )
                assignments[work_item_id] = {
                    "task_id": task_id, "assignment_type": assignment_type,
                    "linked_investigation_id": linked_investigation_id,
                }
        for work_item_id, previous in existing_tasks.items():
            if work_item_id not in expected_ids and previous["status"] != "Closed":
                db.execute(
                    """UPDATE follow_up_tasks SET status='Closed',task_id=NULL,assignment_type='closed',
                       linked_investigation_id=NULL,updated_at=? WHERE work_item_id=?""",
                    (now, work_item_id),
                )
        return assignments


@app.get("/api/data-quality")
def get_data_quality() -> dict[str, Any]:
    data = records()
    duplicates: list[dict[str, str]] = []
    seen: dict[tuple[Any, ...], str] = {}
    delayed = []
    for item in data:
        key = (item["latitude"], item["longitude"], item["observed_at"], item["location"], item["category"])
        if key in seen:
            duplicates.append({"record_id": item["id"], "possible_match": seen[key], "location": item["location"]})
        else:
            seen[key] = item["id"]
        delay_hours = (datetime.fromisoformat(item["reported_at"]) - datetime.fromisoformat(item["observed_at"])).total_seconds() / 3600
        if delay_hours > 24:
            delayed.append({"record_id": item["id"], "location": item["location"], "delay_hours": round(delay_hours)})
    evidence_gaps = [
        (record["id"], field)
        for record in data for field in missing_evidence_fields(record)
    ]
    return {
        "possible_duplicates": duplicates, "delayed_reports": delayed, "records_reviewed": len(data),
        "evidence_gap_items": len(evidence_gaps),
        "unique_records_with_evidence_gaps": len({record_id for record_id, _ in evidence_gaps}),
        "possible_duplicate_items": len(duplicates), "reporting_delay_items": len(delayed),
    }


def missing_work_queue() -> list[dict[str, Any]]:
    data = records()
    by_id = {item["id"]: item for item in data}
    quality = get_data_quality()
    evidence_items = get_missing()
    duplicates = [{
        "work_item_id": f"QUALITY:DUPLICATE:{item['record_id']}:{item['possible_match']}",
        "work_item_type": "Possible duplicate", "record_id": item["record_id"],
        "event_id": by_id[item["record_id"]]["event_id"], "field_key": "possible_duplicate",
        "field": "Possible duplicate", "category": "Data quality review", "location": item["location"],
        "reported_at": by_id[item["record_id"]]["reported_at"],
        "reported_at_future": timestamp_is_future(by_id[item["record_id"]]["reported_at"]),
        "status": by_id[item["record_id"]]["investigation_status"], 
        "is_active": by_id[item["record_id"]]["investigation_status"] != "Closed",
        "priority": "Elevated", "task_id": f"DQ-DUP-{item['record_id']}-{item['possible_match']}",
        "task_assignment": "Data-quality review", "linked_investigation_id": None,
        "action": f"Compare with {item['possible_match']} before merging",
    } for item in quality["possible_duplicates"]]
    delays = [{
        "work_item_id": f"QUALITY:DELAY:{item['record_id']}", "work_item_type": "Reporting delay",
        "record_id": item["record_id"], "event_id": by_id[item["record_id"]]["event_id"],
        "field_key": "reporting_delay", "field": "Delayed reporting",
        "category": "Reporting timeliness", "location": item["location"],
        "reported_at": by_id[item["record_id"]]["reported_at"],
        "reported_at_future": timestamp_is_future(by_id[item["record_id"]]["reported_at"]),
        "status": by_id[item["record_id"]]["investigation_status"],
        "is_active": by_id[item["record_id"]]["investigation_status"] != "Closed",
        "priority": "Elevated", "task_id": f"DQ-DELAY-{item['record_id']}",
        "task_assignment": "Reporting-delay review", "linked_investigation_id": None,
        "action": f"Review the {item['delay_hours']}-hour reporting delay",
    } for item in quality["delayed_reports"]]
    return [
        *evidence_items, *duplicates, *delays,
    ]


@app.get("/api/missing-work-queue")
def get_missing_work_queue() -> list[dict[str, Any]]:
    return missing_work_queue()


@app.get("/api/investigations")
def get_investigations() -> list[dict[str, Any]]:
    init_db()
    with SessionLocal() as db:
        results = []
        for row in db.scalars(select(InvestigationRecord).order_by(InvestigationRecord.created_at.desc())):
            item = {
                "id": row.id, "event_id": row.event_id, "location": row.location, "status": row.status,
                "priority": row.priority, "created_at": row.created_at, "sla_hours": row.sla_hours,
                "notes": row.notes, "history": row.history,
            }
            item["history"] = json.loads(item["history"])
            age = max(0, (current_time() - datetime.fromisoformat(item["created_at"])).total_seconds() / 3600)
            item["age_hours"] = round(age)
            item["sla_breached"] = item["status"] != "Closed" and age > item["sla_hours"]
            item["hours_overdue"] = math.ceil(age - item["sla_hours"]) if item["sla_breached"] else 0
            item["hours_remaining"] = max(0, math.ceil(item["sla_hours"] - age))
            results.append(item)
        return results


@app.patch("/api/investigations/{investigation_id}", dependencies=[Depends(require_write_token)])
def update_investigation(investigation_id: str, update: InvestigationUpdate) -> dict[str, Any]:
    allowed_status = {"Open", "Under Review", "Escalated", "Closed"}
    allowed_priority = {"Routine", "Elevated", "High", "Critical"}
    if update.status is not None and update.status not in allowed_status:
        raise HTTPException(422, "Status must be Open, Under Review, Escalated, or Closed.")
    if update.priority is not None and update.priority not in allowed_priority:
        raise HTTPException(422, "Priority must be Routine, Elevated, High, or Critical.")
    init_db()
    with SessionLocal() as db:
        row = db.get(InvestigationRecord, investigation_id)
        if row is None:
            raise HTTPException(404, "Investigation not found.")
        history = json.loads(row.history)
        changes: list[str] = []
        if update.status and update.status != row.status:
            changes.append(f"Status changed from {row.status} to {update.status}")
        if update.priority and update.priority != row.priority:
            changes.append(f"Priority changed from {row.priority} to {update.priority}")
        if update.sla_hours and update.sla_hours != row.sla_hours:
            changes.append(f"SLA target changed from {row.sla_hours} to {update.sla_hours} hours")
        note = update.note.strip() if update.note else ""
        if note:
            changes.append(f"Note added: {note}")
        if not changes:
            raise HTTPException(422, "Provide a new status, priority, or note.")
        history_entry: dict[str, Any] = {"at": current_time().isoformat(), "changes": changes}
        if update.status and update.status != row.status:
            history_entry.update({
                "status_from": row.status,
                "status_to": update.status,
                "sla_hours": update.sla_hours or row.sla_hours,
            })
        history.append(history_entry)
        row.status = update.status or row.status
        row.priority = update.priority or row.priority
        row.sla_hours = update.sla_hours or row.sla_hours
        row.notes = (row.notes + ("\n" if row.notes else "") + note) if note else row.notes
        row.history = json.dumps(history)
        db.commit()
    return next(item for item in get_investigations() if item["id"] == investigation_id)


@app.get("/api/sla")
def get_sla_metrics() -> dict[str, Any]:
    items = get_investigations()
    active = [item for item in items if item["status"] != "Closed"]
    closed_durations: list[float] = []
    escalated_durations: list[float] = []
    closed_within_sla = 0
    for item in items:
        created_at = datetime.fromisoformat(item["created_at"])
        transitions = []
        for entry in item["history"]:
            status_to = entry.get("status_to")
            if status_to is None:
                status_to = next((
                    target for target in ("Closed", "Escalated")
                    if any(
                        change.casefold().startswith("status changed ")
                        and change.casefold().endswith(f"to {target.casefold()}")
                        for change in entry["changes"]
                    )
                ), None)
            if status_to in {"Closed", "Escalated"}:
                transitions.append((status_to, entry))
        closed = next((entry for status, entry in transitions if status == "Closed"), None)
        escalated = next((entry for status, entry in transitions if status == "Escalated"), None)
        if closed:
            hours = max(0, (datetime.fromisoformat(closed["at"]) - created_at).total_seconds() / 3600)
            closed_durations.append(hours)
            closed_within_sla += hours <= closed.get("sla_hours", item["sla_hours"])
        if escalated:
            hours = max(0, (datetime.fromisoformat(escalated["at"]) - created_at).total_seconds() / 3600)
            escalated_durations.append(hours)
    breached = sum(item["sla_breached"] for item in active)
    return {
        "active_investigations": len(active), "overdue_investigations": breached,
        "overdue_rate": round(breached / max(1, len(active)), 3),
        "sla_breach_rate": round(breached / max(1, len(items)), 3),
        "closed_count": len(closed_durations),
        "closed_within_sla_percent": round(100 * closed_within_sla / max(1, len(closed_durations)), 1),
        "median_time_to_closure_hours": round(statistics.median(closed_durations), 1) if closed_durations else None,
        "median_time_to_escalation_hours": round(statistics.median(escalated_durations), 1) if escalated_durations else None,
        "note": "SLA hours are configurable prototype settings, not official public-health standards.",
    }


def metric(y_true: list[bool], y_pred: list[bool]) -> dict[str, float | int]:
    tp = sum(actual and predicted for actual, predicted in zip(y_true, y_pred))
    fp = sum(not actual and predicted for actual, predicted in zip(y_true, y_pred))
    fn = sum(actual and not predicted for actual, predicted in zip(y_true, y_pred))
    tn = sum(not actual and not predicted for actual, predicted in zip(y_true, y_pred))
    precision = tp / max(1, tp + fp)
    recall = tp / max(1, tp + fn)
    return {"precision": round(precision, 3), "recall": round(recall, 3),
            "f1": round(2 * precision * recall / max(1e-9, precision + recall), 3),
            "confusion_matrix": [[tn, fp], [fn, tp]]}


@app.get("/api/evaluation")
def evaluation() -> dict[str, Any]:
    data = records()
    y_true: list[bool] = []
    baseline_predictions: list[bool] = []
    aware_predictions: list[bool] = []
    for i, first in enumerate(data):
        for second in data[i + 1:]:
            link = score_pair(first, second)
            group = first.get("ground_truth_group")
            y_true.append(bool(group and group == second.get("ground_truth_group")))
            baseline_predictions.append(link["baseline_score"] >= 0.52)
            aware_predictions.append(link["score"] >= 0.82)
    positive_pairs = sum(y_true)
    return {
        "sample_pairs": len(y_true), "positive_pairs": positive_pairs,
        "negative_pairs": len(y_true) - positive_pairs,
        "baseline_threshold": 0.52, "evidence_aware_threshold": RELATIONSHIP_CANDIDATE_THRESHOLD,
        "baseline": metric(y_true, baseline_predictions),
        "trace_one": metric(y_true, aware_predictions),
        "missing_follow_up_records": sum(item["follow_up"] != "Complete" for item in data),
        "label_used_as_score_feature": False,
        "held_out_validation_split": False,
        "note": (
            "Calculated over every generated synthetic report pair. ground_truth_group is used only to "
            "construct evaluation labels, not as a score input. The deterministic synthetic labels and "
            "features are generated together, thresholds are development choices, and there is no "
            "independent held-out validation split (no held-out validation split). Perfect metrics, if observed, are not evidence of "
            "generalization, calibrated probabilities, transmission, or clinical performance."
        ),
    }


@app.get("/api/simulations")
def get_simulations() -> list[dict[str, Any]]:
    with connect() as db:
        rows = db.execute("SELECT id,created_at,parameters,result FROM simulation_runs ORDER BY id DESC").fetchall()
    history = []
    for row in rows:
        result = json.loads(row["result"])
        history.append({
            "run_id": str(row["id"]), "created_at": row["created_at"],
            "parameters": json.loads(row["parameters"]), **result,
        })
    return history


@app.post("/api/simulations", dependencies=[Depends(require_write_token)])
def run_simulation(request: SimulationRequest) -> dict[str, Any]:
    data = records()
    total = len(data)
    follow_up_targets = round(total * request.missing_follow_up_percent / 100)
    precision_impacts = total if request.location_precision_km > 0 else 0
    duplicate_count = round(total * request.duplicate_frequency_percent / 100)
    original_completeness = sum(evidence_completeness(item) for item in data) / max(1, total)
    modified = [dict(item, missing_fields=sorted(missing_evidence_fields(item))) for item in data]
    existing_tasks = sync_follow_up_tasks(data)
    run_token = uuid4().hex[:8]
    follow_ups_changed = 0
    for index, item in enumerate(modified):
        original = data[index]
        if index < follow_up_targets:
            if original["follow_up"] != "Missing":
                follow_ups_changed += 1
            item["follow_up"] = "Missing"
            if "follow_up" not in item["missing_fields"]:
                item["missing_fields"].append("follow_up")
        if request.location_precision_km > 0:
            if "location_precision" not in item["missing_fields"]:
                item["missing_fields"].append("location_precision")
            distance = request.location_precision_km * (0.25 + 0.75 * ((index % 7 + 1) / 7))
            bearing = math.radians((index * 137.507764 + 43) % 360)
            latitude = item["latitude"]
            longitude_scale = 111.32 * max(0.2, math.cos(math.radians(latitude)))
            item["latitude"] += distance * math.cos(bearing) / 111.32
            item["longitude"] += distance * math.sin(bearing) / longitude_scale
        if request.reporting_delay_hours:
            item["reported_at"] = (
                datetime.fromisoformat(item["reported_at"]) + timedelta(hours=request.reporting_delay_hours)
            ).isoformat()
    duplicates = []
    for index in range(duplicate_count):
        duplicate = dict(modified[index % len(modified)], missing_fields=list(modified[index % len(modified)]["missing_fields"]))
        duplicate.update({"id": f"SIM-DUP-{index + 1:03d}", "event_id": f"EV-SIM-D{index + 1:03d}", "cluster_id": None})
        duplicates.append(duplicate)
    modified.extend(duplicates)
    for index in range(request.unrelated_nearby_events):
        source = data[index % total]
        synthetic_neighbor = {
            **source, "id": f"SIM-NEAR-{index + 1:03d}", "event_id": f"EV-SIM-N{index + 1:03d}",
            "cluster_id": None, "ground_truth_group": None,
            "location": f"{source['location']} · unrelated synthetic area",
            "latitude": source["latitude"] + 0.08 * (1 if index % 2 else -1),
            "longitude": source["longitude"] + 0.07, "source_reliability": 0.08,
            "missing_fields": ["follow_up", "source_detail", "location_precision"], "follow_up": "Missing",
            "investigation_status": "Open",
        }
        modified.append(synthetic_neighbor)
    original_by_id = {item["id"]: item for item in data}
    task_assignments: list[dict[str, Any]] = []
    for simulated_record in modified:
        original = original_by_id.get(simulated_record["id"])
        original_gaps = missing_evidence_fields(original) if original else set()
        for field in sorted(missing_evidence_fields(simulated_record)):
            work_item_id = f"EVIDENCE:{simulated_record['id']}:{field}"
            previous = existing_tasks.get(work_item_id)
            if simulated_record["investigation_status"] == "Closed":
                assignment = "closed"
                task_id = None
            elif original and field in original_gaps:
                assignment = "reused"
                task_id = previous["task_id"] if previous else f"SIM-FU-{run_token}-{simulated_record['id']}-{field.upper()}"
            else:
                assignment = "created"
                task_id = f"SIM-FU-{run_token}-{simulated_record['id']}-{field.upper()}"
            priority = "High" if field == "follow_up" else "Elevated"
            rationale = (
                "A missing follow-up field receives High priority for source verification."
                if field == "follow_up" else
                "This evidence-quality limitation receives Elevated review priority."
            )
            task_assignments.append({
                "work_item_id": work_item_id, "record_id": simulated_record["id"], "field": field,
                "assignment": assignment, "task_id": task_id, "priority": priority,
                "priority_rationale": rationale,
            })
    simulated_completeness = sum(evidence_completeness(item) for item in modified) / max(1, len(modified))
    uncertainty_components = {
        "missing_evidence": round((1 - simulated_completeness) * 100, 1),
        "reporting_delay": round(min(12, request.reporting_delay_hours / 24), 1),
        "location_precision": round(min(12, request.location_precision_km / 10), 1),
        "duplicate_frequency": round(min(8, request.duplicate_frequency_percent / 10), 1),
        "unrelated_nearby_events": round(min(8, request.unrelated_nearby_events / 4), 1),
    }
    simulated_uncertainty = min(100, sum(uncertainty_components.values()))
    baseline_links = 0
    evidence_aware_links = 0
    unrelated_nearby_suggested_links = 0
    for index, first in enumerate(modified):
        for second in modified[index + 1:]:
            pair = score_pair(first, second)
            baseline_links += pair["baseline_score"] >= 0.52
            suggested = pair["score"] >= RELATIONSHIP_CANDIDATE_THRESHOLD
            evidence_aware_links += suggested
            if suggested and (
                first["id"].startswith("SIM-NEAR-") or second["id"].startswith("SIM-NEAR-")
            ):
                unrelated_nearby_suggested_links += 1

    def is_delayed(item: dict[str, Any]) -> bool:
        return (
            datetime.fromisoformat(item["reported_at"]) - datetime.fromisoformat(item["observed_at"])
        ).total_seconds() > 24 * 3600

    delayed_before = sum(is_delayed(item) for item in data)
    delayed_after = sum(is_delayed(item) for item in modified)
    gap_items = sum(len(missing_evidence_fields(item)) for item in modified)
    records_with_gaps = sum(bool(missing_evidence_fields(item)) for item in modified)
    created_tasks = sum(item["assignment"] == "created" for item in task_assignments)
    reused_tasks = sum(item["assignment"] == "reused" for item in task_assignments)
    closed_items_not_reopened = sum(item["assignment"] == "closed" for item in task_assignments)
    priority_changes = [
        {key: item[key] for key in ("record_id", "field", "priority", "priority_rationale")}
        for item in task_assignments if item["assignment"] == "created"
    ]
    result = {
        "calculation_version": 2, "synthetic": True, "record_count": total, "modified_record_count": len(modified),
        "follow_ups_removed": follow_ups_changed, "follow_up_records_affected": follow_up_targets,
        "follow_up_tasks_created": created_tasks, "follow_up_tasks_reused": reused_tasks,
        "closed_follow_up_items_not_reopened": closed_items_not_reopened,
        "follow_up_task_assignments": task_assignments, "priority_changes": priority_changes,
        "delayed_reports_before": delayed_before, "delayed_reports": delayed_after,
        "reporting_delay_items_added": max(0, delayed_after - delayed_before),
        "duplicate_records_added": duplicate_count, "location_precision_impacts": precision_impacts,
        "duplicate_review_tasks_created": duplicate_count,
        "unrelated_nearby_events_added": request.unrelated_nearby_events,
        "evidence_gap_items_detected": gap_items,
        "unique_records_with_evidence_gaps": records_with_gaps,
        "missing_information_detected": records_with_gaps,
        "original_completeness": round(original_completeness * 100, 1),
        "simulated_completeness": round(simulated_completeness * 100, 1),
        "uncertainty_before": round((1 - original_completeness) * 100, 1),
        "uncertainty_after": round(simulated_uncertainty, 1),
        "uncertainty_components": uncertainty_components,
        "baseline_links": baseline_links, "evidence_aware_links": evidence_aware_links,
        "unrelated_nearby_suggested_links": unrelated_nearby_suggested_links,
        "dataset_comparison": [
            {
                "record_id": data[index]["id"],
                "original_follow_up": data[index]["follow_up"],
                "scenario_follow_up": modified[index]["follow_up"],
                "region": data[index]["location"],
                "original_location": f"{data[index]['latitude']:.4f}, {data[index]['longitude']:.4f}",
                "scenario_location": f"{modified[index]['latitude']:.4f}, {modified[index]['longitude']:.4f}",
                "original_reported_at": data[index]["reported_at"],
                "scenario_reported_at": modified[index]["reported_at"],
                "missing_fields_before": ", ".join(sorted(missing_evidence_fields(data[index]))) or "None",
                "missing_fields_after": ", ".join(modified[index]["missing_fields"]) or "None",
            }
            for index in range(min(8, total))
        ],
        "parameters": request.model_dump(),
        "interpretation": (
            "Scenario-only data changes do not modify saved reports or investigations. Follow-up task "
            "counts distinguish newly created tasks from existing tasks reused and closed records not "
            "reopened. Missing evidence reduces completeness and raises uncertainty; it does not "
            "increase disease risk or relationship confidence."
        ),
    }
    if request.missing_follow_up_percent or request.reporting_delay_hours or request.duplicate_frequency_percent or request.location_precision_km or request.unrelated_nearby_events:
        result["interpretation"] += (
            " Reporting-delay items, duplicate reviews, location-precision gaps, and unrelated-neighbor "
            "records are counted as separate data-quality effects."
        )
    created_at = current_time().isoformat()
    init_db()
    with connect() as db:
        cursor = db.execute(
            "INSERT INTO simulation_runs(created_at,parameters,result) VALUES(?,?,?)",
            (created_at, json.dumps(request.model_dump()), "{}"),
        )
        result["run_id"] = str(cursor.lastrowid)
        result["created_at"] = created_at
        db.execute("UPDATE simulation_runs SET result=? WHERE id=?",
                   (json.dumps(result), cursor.lastrowid))
    return result


@app.get("/api/exports/{dataset}.csv")
def export_csv(
    dataset: str,
    category: str | None = None,
    priority: str | None = None,
    status: str | None = None,
    search: str | None = None,
) -> StreamingResponse:
    with connect() as db:
        simulations = [
            {"created_at": row["created_at"], **json.loads(row["result"])}
            for row in db.execute("SELECT created_at,result FROM simulation_runs ORDER BY id")
        ]
    evaluation_metrics = evaluation()
    choices: dict[str, list[dict[str, Any]]] = {
        "events": [public_record(item) for item in records()], "relationships": relationships(), "missing": missing_work_queue(),
        "investigations": get_investigations(), "simulations": simulations,
        "evaluation": [
            {"model": model, "precision": result["precision"], "recall": result["recall"],
             "f1": result["f1"], "confusion_matrix": json.dumps(result["confusion_matrix"]),
             "sample_pairs": evaluation_metrics["sample_pairs"],
             "positive_pairs": evaluation_metrics["positive_pairs"],
             "negative_pairs": evaluation_metrics["negative_pairs"],
             "threshold": evaluation_metrics["baseline_threshold"] if model == "Proximity baseline"
             else evaluation_metrics["evidence_aware_threshold"],
             "held_out_validation_split": evaluation_metrics["held_out_validation_split"],
             "label_used_as_score_feature": evaluation_metrics["label_used_as_score_feature"],
             "evaluation_note": evaluation_metrics["note"]}
            for model, result in [("Proximity baseline", evaluation_metrics["baseline"]),
                                  ("TRACE-ONE evidence-aware", evaluation_metrics["trace_one"])]
        ],
    }
    if dataset not in choices:
        raise HTTPException(404, "Export must be events, relationships, missing, investigations, simulations, or evaluation.")
    output = io.StringIO()
    rows = choices[dataset]
    if dataset == "missing":
        if category:
            rows = [row for row in rows if row["category"] == category]
        if priority:
            rows = [row for row in rows if row["priority"] == priority]
        if status:
            rows = [
                row for row in rows
                if (row["is_active"] if status == "Active" else row["status"] == status)
            ]
        if search:
            needle = search.casefold()
            rows = [
                row for row in rows
                if needle in " ".join(str(value) for value in row.values()).casefold()
            ]
    columns = list(dict.fromkeys(key for row in rows for key in row)) if rows else ["status"]
    writer = csv.DictWriter(output, fieldnames=columns, extrasaction="ignore")
    writer.writeheader()
    writer.writerows(rows)
    output.seek(0)
    return StreamingResponse(iter([output.getvalue()]), media_type="text/csv",
                             headers={"Content-Disposition": f'attachment; filename="trace-one-{dataset}.csv"'})


init_db()
