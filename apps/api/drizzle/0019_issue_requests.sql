CREATE TABLE "issue_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"issue_id" uuid NOT NULL,
	"user_id" uuid,
	"action" text NOT NULL,
	"data" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "issue_quotes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"issue_id" uuid NOT NULL,
	"provider_id" uuid,
	"amount_cents" bigint NOT NULL,
	"description" text,
	"estimated_days" integer,
	"quoted_on" date NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_at" timestamp with time zone,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "attachments" DROP CONSTRAINT "attachments_single_owner";--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "issue_id" uuid;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "priority" text DEFAULT 'normal' NOT NULL;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "requested_on" date;--> statement-breakpoint
-- Pendências que já existiam: a data do pedido é o dia em que foram anotadas.
UPDATE "issues" SET "requested_on" = ("created_at" AT TIME ZONE 'America/Sao_Paulo')::date;--> statement-breakpoint
ALTER TABLE "issues" ALTER COLUMN "requested_on" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "issue_events" ADD CONSTRAINT "issue_events_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_events" ADD CONSTRAINT "issue_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_quotes" ADD CONSTRAINT "issue_quotes_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_quotes" ADD CONSTRAINT "issue_quotes_provider_id_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."providers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_quotes" ADD CONSTRAINT "issue_quotes_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "issue_events_issue_idx" ON "issue_events" USING btree ("issue_id","created_at");--> statement-breakpoint
CREATE INDEX "issue_quotes_issue_idx" ON "issue_quotes" USING btree ("issue_id");--> statement-breakpoint
CREATE UNIQUE INDEX "issue_quotes_one_approved" ON "issue_quotes" USING btree ("issue_id") WHERE "issue_quotes"."status" = 'approved';--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attachments_issue_idx" ON "attachments" USING btree ("issue_id");--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_single_owner" CHECK (num_nonnulls("attachments"."record_id", "attachments"."equipment_id", "attachments"."document_id", "attachments"."issue_id") = 1);--> statement-breakpoint
-- O orçamento único de cada pendência vira o primeiro orçamento da solicitação. Já estava
-- decidido quando a pendência tinha sido agendada ou resolvida.
INSERT INTO "issue_quotes" ("issue_id", "provider_id", "amount_cents", "quoted_on", "status", "decided_at", "created_by_id", "created_at")
SELECT "id", "provider_id", "quote_cents", ("created_at" AT TIME ZONE 'America/Sao_Paulo')::date,
  CASE WHEN "status" IN ('scheduled', 'resolved') THEN 'approved' ELSE 'pending' END,
  CASE WHEN "status" IN ('scheduled', 'resolved') THEN COALESCE("resolved_at", "updated_at") END,
  "created_by_id", "created_at"
FROM "issues" WHERE "quote_cents" IS NOT NULL;--> statement-breakpoint
-- Linha do tempo das que já existiam: a abertura e, quando houve, a conclusão com o registro.
INSERT INTO "issue_events" ("issue_id", "user_id", "action", "data", "created_at")
SELECT "id", "created_by_id", 'created', NULL, "created_at" FROM "issues";--> statement-breakpoint
INSERT INTO "issue_events" ("issue_id", "user_id", "action", "data", "created_at")
SELECT "id", NULL, 'completed', CASE WHEN "record_id" IS NOT NULL THEN jsonb_build_object('recordId', "record_id") END, "resolved_at"
FROM "issues" WHERE "resolved_at" IS NOT NULL;--> statement-breakpoint
-- Situações antigas para as novas: orçada aguarda aprovação; agendada já foi aprovada.
UPDATE "issues" SET "status" = CASE "status"
  WHEN 'quoted' THEN 'awaiting_approval'
  WHEN 'scheduled' THEN 'approved'
  WHEN 'resolved' THEN 'done'
  ELSE "status" END;
