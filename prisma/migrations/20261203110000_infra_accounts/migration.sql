BEGIN;

CREATE TABLE "gainde_v1"."infra_accounts" (
  "id" UUID PRIMARY KEY,
  "email" VARCHAR(254) NOT NULL,
  "display_name" VARCHAR(100) NOT NULL,
  "password_hash" VARCHAR(256) NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "infra_accounts_email_key" ON "gainde_v1"."infra_accounts" ("email");

CREATE TABLE "gainde_v1"."infra_workspaces" (
  "id" UUID PRIMARY KEY,
  "owner_id" UUID NOT NULL REFERENCES "gainde_v1"."infra_accounts" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "infra_workspaces_owner_id_key" ON "gainde_v1"."infra_workspaces" ("owner_id");

CREATE TABLE "gainde_v1"."infra_sessions" (
  "id" UUID PRIMARY KEY,
  "account_id" UUID NOT NULL REFERENCES "gainde_v1"."infra_accounts" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "token_hash" VARCHAR(64) NOT NULL,
  "expires_at" TIMESTAMPTZ(3) NOT NULL
);
CREATE UNIQUE INDEX "infra_sessions_token_hash_key" ON "gainde_v1"."infra_sessions" ("token_hash");
CREATE INDEX "infra_sessions_account_id_idx" ON "gainde_v1"."infra_sessions" ("account_id");
CREATE INDEX "infra_sessions_expires_at_idx" ON "gainde_v1"."infra_sessions" ("expires_at");

CREATE TABLE "gainde_v1"."infra_reset_tokens" (
  "id" UUID PRIMARY KEY,
  "account_id" UUID NOT NULL REFERENCES "gainde_v1"."infra_accounts" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "token_hash" VARCHAR(64) NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expires_at" TIMESTAMPTZ(3) NOT NULL
);
CREATE UNIQUE INDEX "infra_reset_tokens_token_hash_key" ON "gainde_v1"."infra_reset_tokens" ("token_hash");
CREATE INDEX "infra_reset_tokens_account_id_idx" ON "gainde_v1"."infra_reset_tokens" ("account_id");
CREATE INDEX "infra_reset_tokens_expires_at_idx" ON "gainde_v1"."infra_reset_tokens" ("expires_at");

ALTER TABLE "gainde_v1"."mail_outbox"
  ALTER COLUMN "account_id" DROP NOT NULL,
  ADD COLUMN "infra_account_id" UUID,
  ADD CONSTRAINT "mail_outbox_infra_account_id_fkey"
    FOREIGN KEY ("infra_account_id") REFERENCES "gainde_v1"."infra_accounts" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "mail_outbox_account_scope_check"
    CHECK (("account_id" IS NOT NULL) <> ("infra_account_id" IS NOT NULL));
CREATE INDEX "mail_outbox_infra_account_id_kind_idx" ON "gainde_v1"."mail_outbox" ("infra_account_id", "kind");

COMMIT;
