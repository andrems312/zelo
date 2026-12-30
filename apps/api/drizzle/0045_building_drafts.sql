CREATE TABLE "building_drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"data" jsonb NOT NULL,
	"dedupe_key" text NOT NULL,
	"manager_name" text,
	"manager_email" text,
	"proposed_access" "member_role" DEFAULT 'editor' NOT NULL,
	"message" text,
	"token_hash" text,
	"expires_at" timestamp with time zone NOT NULL,
	"sent_count" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"decline_reason" text,
	"ended_at" timestamp with time zone,
	"accepted_by_id" uuid,
	"canceled_by_id" uuid,
	"building_id" uuid,
	"linked_existing" boolean DEFAULT false NOT NULL,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "building_drafts_tokenHash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "building_managements" ADD COLUMN "draft_id" uuid;--> statement-breakpoint
ALTER TABLE "building_drafts" ADD CONSTRAINT "building_drafts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "building_drafts" ADD CONSTRAINT "building_drafts_accepted_by_id_users_id_fk" FOREIGN KEY ("accepted_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "building_drafts" ADD CONSTRAINT "building_drafts_canceled_by_id_users_id_fk" FOREIGN KEY ("canceled_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "building_drafts" ADD CONSTRAINT "building_drafts_building_id_properties_id_fk" FOREIGN KEY ("building_id") REFERENCES "public"."properties"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "building_drafts" ADD CONSTRAINT "building_drafts_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "building_drafts_org_idx" ON "building_drafts" USING btree ("organization_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "building_drafts_pending_dedupe" ON "building_drafts" USING btree ("organization_id","dedupe_key") WHERE "building_drafts"."status" = 'pending';--> statement-breakpoint
ALTER TABLE "building_managements" ADD CONSTRAINT "building_managements_draft_id_building_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."building_drafts"("id") ON DELETE set null ON UPDATE no action;