"""One market label per priced symbol: crypto pairs CRYPTO, the TAIEX TW-INDEX

Revision ID: 2026_12_11_price_market_labels
Revises: 2026_11_28_drop_user_activity_logs
Create Date: 2026-12-11

The nightly sync took a symbol's market from its holdings' labels. Two BTC-USD
lots labelled US made it store Bitcoin's bars (weekends included) as US rows,
and each market's trading calendar is read off its rows, so the US calendar
gained Saturdays and Sundays: every US stock read two sessions stale on a
Monday. The sync now decides crypto by asset type; this moves the rows already
written. ^TWII's history before the TW-INDEX label (2026-10-12) still says
INDEX, which made the series look frozen; it gets the same label.

The upsert never rewrites a row's market, so without this the wrong labels
would stay. Pairs are named outright, never matched by base ticker: BTC is also
a US-listed fund. Data only: no schema change, no RLS. The old labels are not
kept, so downgrade does nothing.
"""

from alembic import op

revision = "2026_12_11_price_market_labels"
down_revision = "2026_11_28_drop_user_activity_logs"
branch_labels = None
depends_on = None

# The Yahoo pairs app/modules/portfolio/symbols.py writes for crypto holdings
# (_CRYPTO_BASES + "-USD"), frozen here as of this migration.
CRYPTO_PAIRS = (
    "BTC-USD", "ETH-USD", "SOL-USD", "BNB-USD", "XRP-USD", "ADA-USD",
    "DOGE-USD", "DOT-USD", "AVAX-USD", "MATIC-USD", "LTC-USD",
)


def upgrade() -> None:
    pairs = ", ".join(f"'{p}'" for p in CRYPTO_PAIRS)
    op.execute(
        f"UPDATE historical_prices SET market = 'CRYPTO' "
        f"WHERE symbol IN ({pairs}) AND market <> 'CRYPTO'"
    )
    op.execute(
        "UPDATE historical_prices SET market = 'TW-INDEX' "
        "WHERE symbol = '^TWII' AND market <> 'TW-INDEX'"
    )


def downgrade() -> None:
    pass
