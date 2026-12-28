import csv
import io
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app.database import InvestigationRecord, ReportRecord, SessionLocal
from app.main import app, distance_km, missing_evidence_fields, parse_cors_origins, score_pair


client = TestClient(app)
TEST_WRITE_TOKEN = "test-only-write-token-for-automated-tests"
WRITE_HEADERS = {"Authorization": f"Bearer {TEST_WRITE_TOKEN}"}


@pytest.fixture(autouse=True)
def configure_write_token(monkeypatch):
    monkeypatch.setenv("TRACE_ONE_WRITE_TOKEN", TEST_WRITE_TOKEN)


def test_dashboard_and_seed_data_are_available():
    response = client.get("/api/dashboard")
    assert response.status_code == 200
    data = response.json()
    assert data["metrics"]["total_reports"] >= 25
    assert data["events"][0]["synthetic"] is True
    assert all("ground_truth_group" not in item for item in data["events"])


def test_vite_fallback_port_is_allowed_by_api_cors():
    response = client.options("/api/dashboard", headers={
        "Origin": "http://127.0.0.1:5174",
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "authorization,content-type",
    })
    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == "http://127.0.0.1:5174"
    assert "authorization" in response.headers["access-control-allow-headers"].lower()


def test_cors_origins_default_to_local_development_origins():
    assert parse_cors_origins(None) == [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:5174",
        "http://127.0.0.1:5174",
    ]


def test_cors_origins_can_be_configured_for_deployment():
    assert parse_cors_origins(" https://trace-one.onrender.com/, https://preview.example.com ") == [
        "https://trace-one.onrender.com",
        "https://preview.example.com",
    ]
    assert parse_cors_origins("") == []


def test_write_routes_reject_missing_and_invalid_tokens():
    report = {
        "category": "Animal Health", "location": "Synthetic test region",
        "latitude": 29.5, "longitude": 75.5,
        "observation_type": "test report", "source_type": "test feed",
    }
    unauthorized = {"Authorization": "Bearer incorrect-test-token"}

    for headers in ({}, unauthorized):
        assert client.post("/api/reports", json=report, headers=headers).status_code == 401
        assert client.patch(
            "/api/investigations/INV-001", json={"priority": "High"}, headers=headers,
        ).status_code == 401
        assert client.post(
            "/api/simulations", json={"missing_follow_up_percent": 0}, headers=headers,
        ).status_code == 401


def test_write_routes_fail_closed_without_server_token(monkeypatch):
    monkeypatch.delenv("TRACE_ONE_WRITE_TOKEN")
    assert client.get("/api/dashboard").status_code == 200
    response = client.post(
        "/api/simulations",
        json={"missing_follow_up_percent": 0},
        headers=WRITE_HEADERS,
    )
    assert response.status_code == 503


def test_write_routes_reject_short_server_tokens(monkeypatch):
    monkeypatch.setenv("TRACE_ONE_WRITE_TOKEN", "too-short")
    response = client.post(
        "/api/simulations",
        json={"missing_follow_up_percent": 0},
        headers=WRITE_HEADERS,
    )
    assert response.status_code == 503


def test_dashboard_investigations_include_the_sla_fields_used_by_the_ui():
    dashboard = client.get("/api/dashboard").json()
    investigation_list = client.get("/api/investigations").json()
    assert dashboard["investigations"] == investigation_list
    for item in dashboard["investigations"]:
        assert isinstance(item["age_hours"], int)
        assert isinstance(item["hours_remaining"], int)
        assert isinstance(item["hours_overdue"], int)
        assert isinstance(item["sla_breached"], bool)


def test_missing_followups_and_completeness_use_the_same_evidence_basis():
    dashboard = client.get("/api/dashboard").json()
    events = dashboard["events"]
    expected_gaps = sum(item["follow_up"] != "Complete" for item in events)
    expected_completeness = round(100 * sum(
        1 - min(len(set(item["missing_fields"]) | ({"follow_up"} if item["follow_up"] != "Complete" else set())), 4) / 4
        for item in events
    ) / len(events))
    assert dashboard["metrics"]["missing_follow_ups"] == expected_gaps
    assert dashboard["metrics"]["evidence_completeness"] == expected_completeness
    missing_rows = client.get("/api/missing").json()
    assert sum(item["field"] == "Follow Up" for item in missing_rows) == expected_gaps


def test_relationship_breakdown_matches_backend_scoring_inputs_without_labels():
    events = {item["id"]: item for item in client.get("/api/events").json()}
    relationships = client.get("/api/relationships").json()
    assert relationships
    for pair in relationships[:10]:
        first, second = events[pair["source"]], events[pair["target"]]
        assert pair["source_reliability"] == round((first["source_reliability"] + second["source_reliability"]) / 2, 3)
        first_missing = set(first["missing_fields"]) | ({"follow_up"} if first["follow_up"] != "Complete" else set())
        second_missing = set(second["missing_fields"]) | ({"follow_up"} if second["follow_up"] != "Complete" else set())
        first_completeness = 1 - min(len(first_missing), 4) / 4
        second_completeness = 1 - min(len(second_missing), 4) / 4
        assert pair["evidence_completeness"] == round((first_completeness + second_completeness) / 2, 3)
        assert "ground_truth" not in pair
    evaluation = client.get("/api/evaluation").json()
    assert "no held-out validation split" in evaluation["note"]
    assert evaluation["sample_pairs"] == 528
    assert evaluation["held_out_validation_split"] is False
    assert evaluation["label_used_as_score_feature"] is False


def test_missing_queue_csv_exports_the_visible_data_quality_rows():
    missing = client.get("/api/missing").json()
    quality = client.get("/api/data-quality").json()
    export = client.get("/api/exports/missing.csv")
    assert export.status_code == 200
    rows = list(csv.DictReader(io.StringIO(export.text)))
    assert len(rows) == len(missing) + len(quality["possible_duplicates"]) + len(quality["delayed_reports"])
    assert {row["field"] for row in rows} >= {"Follow Up", "Possible duplicate", "Delayed reporting"}


def test_missing_queue_preserves_distinct_gaps_and_excludes_closed_work_from_active_counts():
    response = client.get("/api/missing-work-queue")
    assert response.status_code == 200
    queue = response.json()
    evidence = [item for item in queue if item["work_item_type"] == "Evidence gap"]
    assert len({item["work_item_id"] for item in evidence}) == len(evidence)
    for record_id in ("R-029", "R-030", "R-031", "R-032"):
        items = [item for item in evidence if item["record_id"] == record_id]
        assert {item["field_key"] for item in items} == {
            "follow_up", "source_detail", "location_precision",
        }
        assert len({item["work_item_id"] for item in items}) == 3
    for record_id in ("R-007", "R-011"):
        closed_items = [item for item in evidence if item["record_id"] == record_id]
        assert closed_items
        assert all(item["status"] == "Closed" and not item["is_active"] for item in closed_items)
        assert all(item["task_id"] is None and item["task_assignment"] == "closed" for item in closed_items)
    assert all(item["task_id"] for item in evidence if item["is_active"])


def test_data_quality_separates_gap_items_records_and_reporting_delays():
    quality = client.get("/api/data-quality").json()
    queue = client.get("/api/missing-work-queue").json()
    evidence = [item for item in queue if item["work_item_type"] == "Evidence gap"]
    delays = [item for item in queue if item["work_item_type"] == "Reporting delay"]
    assert quality["evidence_gap_items"] == len(evidence)
    assert quality["unique_records_with_evidence_gaps"] == len({item["record_id"] for item in evidence})
    assert quality["reporting_delay_items"] == len(delays)
    assert not any(item["work_item_type"] == "Reporting delay" for item in evidence)
    r029 = next(item for item in evidence if item["record_id"] == "R-029")
    assert r029["reported_at_future"] is True


def test_missing_queue_csv_applies_search_and_category_filters():
    response = client.get("/api/exports/missing.csv?search=R-029&category=Environmental+Health")
    assert response.status_code == 200
    rows = list(csv.DictReader(io.StringIO(response.text)))
    assert len(rows) == 3
    assert {row["record_id"] for row in rows} == {"R-029"}
    assert {row["field"] for row in rows} == {"Follow Up", "Source Detail", "Location Precision"}


def test_simulation_missingness_reduces_completeness_and_increases_uncertainty():
    response = client.post("/api/simulations", json={"missing_follow_up_percent": 40}, headers=WRITE_HEADERS)
    assert response.status_code == 200
    result = response.json()
    assert result["simulated_completeness"] < result["original_completeness"]
    assert result["uncertainty_after"] > result["uncertainty_before"]
    assert "does not increase disease risk" in result["interpretation"]
    assert result["dataset_comparison"][0]["original_follow_up"] != result["dataset_comparison"][0]["scenario_follow_up"]


def test_simulation_assigns_each_gap_and_keeps_source_records_unchanged():
    original_events = client.get("/api/events").json()
    response = client.post("/api/simulations", json={"missing_follow_up_percent": 40}, headers=WRITE_HEADERS)
    assert response.status_code == 200
    result = response.json()
    assignments = result["follow_up_task_assignments"]
    assert result["follow_up_tasks_created"] == sum(item["assignment"] == "created" for item in assignments)
    assert result["follow_up_tasks_reused"] == sum(item["assignment"] == "reused" for item in assignments)
    assert result["closed_follow_up_items_not_reopened"] == sum(item["assignment"] == "closed" for item in assignments)
    assert result["follow_up_records_affected"] == 13
    assert all(item["task_id"] for item in assignments if item["assignment"] != "closed")
    assert result["evidence_gap_items_detected"] == len(assignments)
    assert result["unique_records_with_evidence_gaps"] == len({item["record_id"] for item in assignments})
    assert client.get("/api/events").json() == original_events


def test_missing_evidence_cannot_raise_pair_score_and_unrelated_neighbors_are_not_suggested():
    events = client.get("/api/events").json()
    complete = next(item for item in events if item["follow_up"] == "Complete" and not item["missing_fields"])
    incomplete = {**complete, "follow_up": "Missing", "missing_fields": ["follow_up"]}
    peer = next(item for item in events if item["id"] != complete["id"])
    assert score_pair(incomplete, peer)["score"] <= score_pair(complete, peer)["score"]
    result = client.post("/api/simulations", json={
        "missing_follow_up_percent": 0, "unrelated_nearby_events": 10,
    }, headers=WRITE_HEADERS).json()
    assert result["unrelated_nearby_suggested_links"] == 0


def test_simulation_history_is_readable_without_mutating_report_data():
    before = client.get("/api/events").json()
    result = client.post(
        "/api/simulations", json={"missing_follow_up_percent": 0}, headers=WRITE_HEADERS,
    ).json()
    history = client.get("/api/simulations")
    assert history.status_code == 200
    saved = next(item for item in history.json() if item["run_id"] == result["run_id"])
    assert saved["parameters"] == result["parameters"]
    assert client.get("/api/events").json() == before
    export = client.get("/api/exports/simulations.csv").text
    header = export.splitlines()[0]
    assert "follow_up_tasks_reused" in header
    assert "evidence_gap_items_detected" in header
    assert result["run_id"] in export


def test_invalid_investigation_status_is_rejected():
    response = client.patch(
        "/api/investigations/INV-001", json={"status": "Confirmed"}, headers=WRITE_HEADERS,
    )
    assert response.status_code == 422


def test_csv_export_has_headers():
    response = client.get("/api/exports/events.csv")
    assert response.status_code == 200
    assert "id,event_id" in response.text
    assert client.get("/api/exports/evaluation.csv").text.startswith("model,precision")
    assert client.get("/api/exports/simulations.csv").status_code == 200
    evaluation_export = client.get("/api/exports/evaluation.csv").text
    assert "held_out_validation_split" in evaluation_export.splitlines()[0]
    assert "there is no independent held-out validation split" in evaluation_export.lower()


def test_data_quality_and_sla_endpoints_return_derived_results():
    quality = client.get("/api/data-quality").json()
    sla = client.get("/api/sla").json()
    assert quality["possible_duplicates"]
    assert quality["delayed_reports"]
    assert sla["closed_count"] > 0
    assert sla["median_time_to_closure_hours"] is not None


def test_simulation_applies_delay_duplicate_and_location_parameters():
    response = client.post("/api/simulations", json={
        "missing_follow_up_percent": 40,
        "reporting_delay_hours": 48,
        "duplicate_frequency_percent": 10,
        "location_precision_km": 20,
        "unrelated_nearby_events": 2,
    }, headers=WRITE_HEADERS)
    assert response.status_code == 200
    result = response.json()
    assert result["delayed_reports"] > 0
    assert result["duplicate_records_added"] > 0
    assert result["location_precision_impacts"] > 0
    assert result["unrelated_nearby_events_added"] == 2
    assert result["modified_record_count"] > result["record_count"]
    comparison = result["dataset_comparison"][0]
    original = dict(zip(("latitude", "longitude"), map(float, comparison["original_location"].split(", "))))
    scenario = dict(zip(("latitude", "longitude"), map(float, comparison["scenario_location"].split(", "))))
    assert distance_km(original, scenario) <= 20.1


def test_investigation_priority_update_persists():
    before = next(item for item in client.get("/api/investigations").json() if item["id"] == "INV-001")
    temporary_priority = "High" if before["priority"] != "High" else "Routine"
    temporary_sla = 24 if before["sla_hours"] != 24 else 48
    updated = client.patch(f"/api/investigations/{before['id']}", json={
        "priority": temporary_priority, "sla_hours": temporary_sla,
    }, headers=WRITE_HEADERS)
    assert updated.status_code == 200
    persisted = next(item for item in client.get("/api/investigations").json() if item["id"] == before["id"])
    assert persisted["priority"] == temporary_priority
    assert persisted["sla_hours"] == temporary_sla
    restored = client.patch(f"/api/investigations/{before['id']}", json={
        "priority": before["priority"], "sla_hours": before["sla_hours"],
    }, headers=WRITE_HEADERS)
    assert restored.status_code == 200


def test_reopening_a_closed_case_does_not_count_another_closure():
    before = client.get("/api/sla").json()["closed_count"]
    closed_case = next(item for item in client.get("/api/investigations").json() if item["status"] == "Closed")
    response = client.patch(
        f"/api/investigations/{closed_case['id']}", json={"status": "Open"}, headers=WRITE_HEADERS,
    )
    assert response.status_code == 200
    assert client.get("/api/sla").json()["closed_count"] == before


def test_sla_hours_round_up_for_remaining_and_overdue(monkeypatch):
    fixed_now = datetime(2026, 1, 1, 12, 0, tzinfo=timezone.utc)
    monkeypatch.setattr("app.main.current_time", lambda: fixed_now)
    investigation_id = "INV-TEST-SLA-ROUNDING"
    with SessionLocal() as db:
        db.add(InvestigationRecord(
            id=investigation_id, event_id="EV-TEST", location="Synthetic test region",
            status="Open", priority="Routine", created_at=(fixed_now - timedelta(hours=47.2)).isoformat(),
            sla_hours=48, notes="", history="[]",
        ))
        db.commit()
    investigation = next(item for item in client.get("/api/investigations").json() if item["id"] == investigation_id)
    assert investigation["hours_remaining"] == 1
    assert investigation["sla_breached"] is False
    with SessionLocal() as db:
        db.delete(db.get(InvestigationRecord, investigation_id))
        db.commit()

    overdue_id = "INV-TEST-SLA-OVERDUE"
    with SessionLocal() as db:
        db.add(InvestigationRecord(
            id=overdue_id, event_id="EV-TEST", location="Synthetic test region",
            status="Open", priority="Routine", created_at=(fixed_now - timedelta(hours=48.2)).isoformat(),
            sla_hours=48, notes="", history="[]",
        ))
        db.commit()
    overdue = next(item for item in client.get("/api/investigations").json() if item["id"] == overdue_id)
    assert overdue["sla_breached"] is True
    assert overdue["hours_overdue"] == 1
    with SessionLocal() as db:
        db.delete(db.get(InvestigationRecord, overdue_id))
        db.commit()


def test_report_creation_persists_follow_up_investigation_and_cleans_up():
    response = client.post("/api/reports", json={
        "category": "Animal Health", "location": "Test region", "latitude": 29.5, "longitude": 75.5,
        "observation_type": "test report", "source_type": "test feed",
    }, headers=WRITE_HEADERS)
    assert response.status_code == 201
    report_id = response.json()["id"]
    investigation_id = f"INV-N{int(report_id.split('-')[1]):03d}"
    persisted = next(item for item in client.get("/api/investigations").json() if item["id"] == investigation_id)
    assert persisted["status"] == "Open"
    with SessionLocal() as db:
        db.delete(db.get(InvestigationRecord, investigation_id))
        db.delete(db.get(ReportRecord, report_id))
        db.commit()
