"""Editing a goal: null clears an optional field, a field left out keeps its value."""

import pytest

pytestmark = pytest.mark.database
BASE = "/api/v1/goals"


def test_editing_a_goal_can_clear_its_description_and_target_date(authenticated_client):
    client = authenticated_client
    r = client.post(f"{BASE}/", json={
        "title": "Japan trip", "category": "vacation", "target_amount": "50000",
        "description": "Autumn leaves", "target_date": "2027-11-01",
    })
    assert r.status_code == 201, r.text
    goal = r.json()["data"]
    assert goal["description"] == "Autumn leaves"
    assert goal["targetDate"].startswith("2027-11-01")

    kept = client.put(f"{BASE}/{goal['id']}", json={"title": "Kyoto trip"}).json()["data"]
    assert kept["description"] == "Autumn leaves"
    assert kept["targetDate"].startswith("2027-11-01")

    r = client.put(f"{BASE}/{goal['id']}", json={"description": None, "target_date": None})
    assert r.status_code == 200, r.text
    cleared = client.get(f"{BASE}/{goal['id']}").json()["data"]
    assert cleared["description"] is None
    assert cleared["targetDate"] is None
    assert cleared["title"] == "Kyoto trip"
