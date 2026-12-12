"""One user's year of goals and wallets, end to end through the HTTP API.

Every endpoint a person touches, in the order they would: salary, an emergency
fund, buying shares, saving for a goal, investing it, linking shares already
owned, selling, paying from the goal, correcting its history, releasing. After
each step the same promises are checked (docs/FINANCIAL_TERMINOLOGY.md):

  * Total Asset = Life + Portfolio + Emergency, and only real money moves it:
    reserving, releasing, linking and editing a goal's rows never do;
  * Life available = Life balance − Σ reserved, and moving goal money into or
    out of a holding leaves it alone;
  * a goal's progress equals its money (reserved + spent + invested) whenever
    its lots sit at cost, gains included once sold.

Harm when broken: money counted twice or lost between wallets and goals, a goal
"done" with nothing behind it, or free cash that is really spoken for.
"""

from decimal import Decimal

import pytest

from tests.test_goal_reservations import api_user  # noqa: F401  fixture

D = Decimal
pytestmark = pytest.mark.api  # runs in CI's main job ("not integration" there means Postgres-only)


@pytest.fixture
def api(api_user, override_get_async_session, monkeypatch):  # noqa: F811
    from fastapi.testclient import TestClient

    import app.core.background_tasks as bg
    import app.modules.portfolio.routers.holdings as holdings
    from app.core.database import get_async_session, get_db
    from app.main import app as fastapi_app
    from app.modules.users.dependencies import get_current_active_user, get_optional_current_user

    async def nothing(*args, **kwargs):
        return None

    # No outside price or history fetch: the test prices every lot itself.
    monkeypatch.setattr(bg, "run_in_background", nothing)
    monkeypatch.setattr(holdings, "fetch_historical_data_background", nothing, raising=False)
    for dep in (get_current_active_user, get_optional_current_user):
        fastapi_app.dependency_overrides[dep] = lambda: api_user
    fastapi_app.dependency_overrides[get_async_session] = override_get_async_session
    fastapi_app.dependency_overrides[get_db] = override_get_async_session
    with TestClient(fastapi_app) as client:
        yield client
    fastapi_app.dependency_overrides.clear()


def _num(value) -> Decimal:
    return D(str(value or 0))


def _ok(response, *codes):
    assert response.status_code in (codes or (200, 201)), response.text
    body = response.json()
    return body.get("data", body) if isinstance(body, dict) else body


class Ledger:
    """The figures a user reads, fetched fresh after every step."""

    def __init__(self, api, goal_id=None):
        self.api, self.goal_id = api, goal_id

    def wallets(self):
        s = _ok(self.api.get("/api/v1/dashboard/stats"))
        life, portfolio, emergency = (_num(s[k]) for k in ("life_wallet", "portfolio_wallet", "emergency_wallet"))
        assert _num(s["total_asset"]) == life + portfolio + emergency
        return life, portfolio, emergency

    def cash(self):
        c = _ok(self.api.get("/api/v1/goals/life-cash"))
        assert _num(c["available"]) == _num(c["lifeBalance"]) - _num(c["reserved"])
        return _num(c["lifeBalance"]), _num(c["available"])

    def goal(self):
        g = _ok(self.api.get(f"/api/v1/goals/{self.goal_id}"))
        money = _num(g["reservedAmount"]) + _num(g["spentAmount"]) + _num(g["legacyAmount"]) + _num(g["investedAmount"])
        return {"progress": _num(g["currentAmount"]), "money": money, "reserved": _num(g["reservedAmount"]),
                "spent": _num(g["spentAmount"]), "invested": _num(g["investedAmount"]),
                "cost": _num(g.get("investedCost")), "status": g["status"]}

    def total(self):
        return sum(self.wallets())


def _txn(api, **body):
    payload = {"type": "income", "wallet_type": "life", "amount": 200000, "currency": "TWD",
               "description": "Salary", "transaction_date": "2026-01-02", "category_name": "Salary"}
    payload.update(body)
    return _ok(api.post("/api/v1/transactions/", json=payload))


def _buy(api, symbol, qty, cost, goal_id=None, **extra):
    body = {"symbol": symbol, "name": symbol, "type": extra.pop("type", "etf"), "exchange": "TWSE",
            "currency": "TWD", "market": "TW", "quantity": qty, "averageCost": cost,
            "purchaseDate": "2026-01-05T04:00:00Z", **extra}
    if goal_id:
        body["goalId"] = goal_id
    return api.post("/api/v1/portfolio/holdings", json=body)


def test_a_year_of_goals_and_wallets(api):
    books = Ledger(api)

    # ── Salary, then an emergency fund ─────────────────────────────────────
    _txn(api)
    _ok(api.post("/api/v1/transactions/transfer", json={
        "from_wallet": "life", "to_wallet": "emergency", "amount": 50000, "transaction_date": "2026-01-03"}))
    assert books.wallets() == (D("150000"), D("0"), D("50000"))

    # The emergency fund is cash or fixed deposits, never shares.
    refused = _buy(api, "0050", 1, 100, wallet_type="emergency")
    assert refused.status_code == 422, refused.text

    # ── The user's own shares ──────────────────────────────────────────────
    own = _ok(_buy(api, "0050", 10, 500))                    # 5,000 from Life
    assert books.wallets() == (D("145000"), D("5000"), D("50000"))

    # ── A goal: reserving moves nothing but free cash ──────────────────────
    goal = _ok(api.post("/api/v1/goals/", json={
        "title": "House deposit", "category": "house_down_payment", "targetAmount": 300000, "currency": "TWD"}))
    books.goal_id = goal["id"]
    g = f"/api/v1/goals/{goal['id']}"
    _ok(api.post(f"{g}/reserve", json={"amount": 40000, "contributionDate": "2026-01-10"}))
    assert books.total() == D("200000")
    assert books.cash() == (D("145000"), D("105000"))
    assert books.goal()["progress"] == books.goal()["money"] == D("40000")

    # ── Investing the goal's money: Life pays, free cash does not move ─────
    bought = _ok(_buy(api, "006208", 20, 100, goal_id=goal["id"]))
    assert bought.get("goalId", bought.get("goal_id")) == goal["id"]
    assert books.wallets() == (D("143000"), D("7000"), D("50000"))
    assert books.cash() == (D("143000"), D("105000"))
    state = books.goal()
    assert (state["reserved"], state["invested"], state["progress"]) == (D("38000"), D("2000"), D("40000"))
    assert state["money"] == state["progress"]

    # ── Linking shares already owned: no cash moves, progress gains their cost
    _ok(api.post(f"{g}/holdings/{own['id']}"))
    assert books.total() == D("200000") and books.cash()[1] == D("105000")
    state = books.goal()
    assert (state["invested"], state["cost"], state["progress"]) == (D("7000"), D("7000"), D("45000"))
    assert state["money"] == state["progress"]
    assert api.post(f"{g}/holdings/{own['id']}").status_code == 400           # already linked

    # ── Selling the linked shares at a gain: proceeds return to the goal ───
    _ok(api.post(f"/api/v1/portfolio/holdings/{own['id']}/sell", json={
        "quantity": 10, "price": 600, "transaction_date": "2026-03-02T04:00:00Z"}))
    assert books.wallets() == (D("149000"), D("2000"), D("50000"))         # +1,000 real gain
    assert books.cash() == (D("149000"), D("105000"))                       # free cash unchanged
    state = books.goal()
    assert (state["reserved"], state["progress"]) == (D("44000"), D("46000"))
    assert state["money"] == state["progress"]

    # ── Paying from the goal: spending, not a second drop in free cash ─────
    _txn(api, type="expense", amount=3000, description="Agent fee", category_name="Housing",
         goal_id=goal["id"], transaction_date="2026-03-05")
    assert books.cash() == (D("146000"), D("105000"))
    state = books.goal()
    assert (state["reserved"], state["spent"], state["progress"]) == (D("41000"), D("3000"), D("46000"))

    # ── Correcting the history ─────────────────────────────────────────────
    rows = _ok(api.get(f"{g}/contributions"))
    kinds = {r["kind"]: r for r in rows}
    assert set(kinds) == {"reserve", "assign", "gain"}
    reserve = kinds["reserve"]["id"]
    _ok(api.patch(f"{g}/contributions/{reserve}", json={"amount": 35000, "contributionDate": "2026-01-12"}))
    assert books.total() == D("198000")                     # editing moves no money
    assert books.cash() == (D("146000"), D("110000"))
    assert books.goal()["progress"] == books.goal()["money"] == D("41000")
    # The sale's gain and the link follow the sale and the lot, not the history.
    assert api.patch(f"{g}/contributions/{kinds['gain']['id']}", json={"amount": 1}).status_code == 400
    assert api.delete(f"{g}/contributions/{kinds['assign']['id']}").status_code == 400
    # Releasing more than the goal holds in cash (36,000 after the sale) is refused.
    assert api.post(f"{g}/release", json={"amount": 36001}).status_code == 422

    # ── Releasing, and what cannot be undone by unlinking ──────────────────
    _ok(api.post(f"{g}/release", json={"amount": 10000}))
    assert books.cash() == (D("146000"), D("120000"))
    assert books.goal()["progress"] == books.goal()["money"] == D("31000")
    assert api.delete(f"{g}/holdings/{bought['id']}").status_code == 400    # the goal paid for it

    # ── Nothing leaked anywhere ────────────────────────────────────────────
    life, portfolio, emergency = books.wallets()
    assert (life, portfolio, emergency) == (D("146000"), D("2000"), D("50000"))
    assert life + portfolio + emergency == D("200000") + D("1000") - D("3000")  # salary + gain − fee


def _listed(api, goal_id):
    """The goal as the goals page reads it: listing stores an emergency fund's status."""
    return next(x for x in _ok(api.get("/api/v1/goals/")) if x["id"] == goal_id)


def test_the_emergency_fund_goal_follows_the_emergency_wallet(api):
    books = Ledger(api)
    _txn(api)
    goal = _ok(api.post("/api/v1/goals/", json={
        "title": "Six months", "category": "emergency_fund", "targetAmount": 60000, "currency": "TWD"}))
    g = f"/api/v1/goals/{goal['id']}"

    # Its money is set aside by a transfer, not by reserving Life cash.
    assert api.post(f"{g}/reserve", json={"amount": 1000}).status_code in (400, 422)
    _ok(api.post("/api/v1/transactions/transfer", json={
        "from_wallet": "life", "to_wallet": "emergency", "amount": 60000, "transaction_date": "2026-01-03"}))
    body = _listed(api, goal["id"])
    assert body["tracksEmergency"] is True
    assert _num(body["valueAmount"]) == D("60000") and body["status"] == "completed"
    assert books.wallets() == (D("140000"), D("0"), D("60000"))
    assert books.cash() == (D("140000"), D("140000"))      # nothing reserved from Life

    # It never holds investments.
    lot = _ok(_buy(api, "0050", 10, 500))
    assert api.post(f"{g}/holdings/{lot['id']}").status_code == 400

    # Spending the fund reopens the goal.
    _ok(api.post("/api/v1/transactions/transfer", json={
        "from_wallet": "emergency", "to_wallet": "life", "amount": 20000, "transaction_date": "2026-02-03"}))
    body = _listed(api, goal["id"])
    assert _num(body["valueAmount"]) == D("40000") and body["status"] == "active"
