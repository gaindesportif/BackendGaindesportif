BEGIN;
ALTER TABLE gainde_v1.products ADD COLUMN player_price_xof INTEGER,
  ADD COLUMN kids_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD CONSTRAINT products_player_price_check CHECK (player_price_xof IS NULL OR player_price_xof > 0);
ALTER TABLE gainde_v1.product_media ADD COLUMN view VARCHAR(8),
  ADD CONSTRAINT product_media_view_check CHECK (view IN ('front', 'back'));
CREATE UNIQUE INDEX product_media_ready_view_key ON gainde_v1.product_media (product_id, view)
  WHERE state = 'ready' AND view IS NOT NULL;
ALTER TABLE gainde_v1.customer_accounts
  ADD COLUMN phone VARCHAR(16), ADD COLUMN region VARCHAR(40), ADD COLUMN locality VARCHAR(120);
ALTER TABLE gainde_v1.customer_prepared_requests ADD COLUMN order_details JSONB;
ALTER TYPE gainde_v1."CustomerRequestStatus" ADD VALUE 'preparing';
ALTER TYPE gainde_v1."CustomerRequestStatus" ADD VALUE 'ready';
CREATE TABLE gainde_v1.product_reviews (
  product_id UUID NOT NULL REFERENCES gainde_v1.products(id) ON DELETE CASCADE ON UPDATE CASCADE,
  account_id UUID NOT NULL REFERENCES gainde_v1.customer_accounts(id) ON DELETE CASCADE ON UPDATE CASCADE,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment VARCHAR(1000) NOT NULL,
  created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(product_id, account_id)
);
CREATE INDEX product_reviews_account_id_idx ON gainde_v1.product_reviews(account_id);
CREATE TABLE gainde_v1.order_push_subscriptions (
  id VARCHAR(64) PRIMARY KEY,
  admin_id UUID NOT NULL REFERENCES gainde_v1.admin_accounts(id) ON DELETE CASCADE ON UPDATE CASCADE,
  endpoint VARCHAR(2048) NOT NULL,
  auth VARCHAR(22) NOT NULL,
  p256dh VARCHAR(87) NOT NULL
);
CREATE INDEX order_push_subscriptions_admin_id_idx ON gainde_v1.order_push_subscriptions(admin_id);
CREATE TABLE gainde_v1.order_push_deliveries (
  request_id UUID NOT NULL REFERENCES gainde_v1.customer_prepared_requests(id) ON DELETE CASCADE ON UPDATE CASCADE,
  subscription_id VARCHAR(64) NOT NULL REFERENCES gainde_v1.order_push_subscriptions(id) ON DELETE CASCADE ON UPDATE CASCADE,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TIMESTAMPTZ(3) NOT NULL,
  PRIMARY KEY(request_id, subscription_id)
);
CREATE INDEX order_push_deliveries_next_attempt_at_idx ON gainde_v1.order_push_deliveries(next_attempt_at);
CREATE INDEX order_push_deliveries_subscription_id_idx ON gainde_v1.order_push_deliveries(subscription_id);
COMMIT;
