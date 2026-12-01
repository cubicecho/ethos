ALTER TABLE "sso_device_clients" ADD COLUMN "id" uuid DEFAULT uuidv7();--> statement-breakpoint
ALTER TABLE "sso_device_clients" DROP CONSTRAINT "sso_device_clients_pkey";--> statement-breakpoint
ALTER TABLE "sso_device_clients" ADD PRIMARY KEY ("id");--> statement-breakpoint
ALTER TABLE "habit_entries" ALTER COLUMN "id" SET DEFAULT uuidv7();--> statement-breakpoint
ALTER TABLE "habits" ALTER COLUMN "id" SET DEFAULT uuidv7();--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "id" SET DEFAULT uuidv7();--> statement-breakpoint
ALTER TABLE "accounts" ALTER COLUMN "id" SET DEFAULT uuidv7();--> statement-breakpoint
ALTER TABLE "sessions" ALTER COLUMN "id" SET DEFAULT uuidv7();--> statement-breakpoint
ALTER TABLE "verifications" ALTER COLUMN "id" SET DEFAULT uuidv7();--> statement-breakpoint
ALTER TABLE "apikeys" ALTER COLUMN "id" SET DEFAULT uuidv7();--> statement-breakpoint
ALTER TABLE "sso_providers" ALTER COLUMN "id" SET DEFAULT uuidv7();--> statement-breakpoint
CREATE UNIQUE INDEX "uq_sso_device_clients_provider_id" ON "sso_device_clients" ("provider_id");