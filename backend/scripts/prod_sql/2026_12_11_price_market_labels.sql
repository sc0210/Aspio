-- Idempotent prod change: one market label per priced symbol.
--
-- Flow (only if not applying via `aspiro update`, which runs the migration itself):
--   1. After 2026_11_28_drop_user_activity_logs.sql, run:
--        docker exec -i aspiro-postgres psql -U aspiro_user -d aspiro_db -f - \
--          < backend/scripts/prod_sql/2026_12_11_price_market_labels.sql
--   2. On the backend: alembic stamp head
-- Matches alembic/versions/2026_12_11_price_market_labels.py exactly. A second run
-- changes nothing: each update matches only rows still under the old label. Data only.
-- Before applying, on 2026-12-11 production had 150 BTC-USD rows under US and 266
-- ^TWII rows under INDEX.

UPDATE historical_prices SET market = 'CRYPTO'
WHERE symbol IN ('BTC-USD', 'ETH-USD', 'SOL-USD', 'BNB-USD', 'XRP-USD', 'ADA-USD',
                 'DOGE-USD', 'DOT-USD', 'AVAX-USD', 'MATIC-USD', 'LTC-USD')
  AND market <> 'CRYPTO';

UPDATE historical_prices SET market = 'TW-INDEX'
WHERE symbol = '^TWII' AND market <> 'TW-INDEX';
