ALTER TYPE "public"."notification_kind" ADD VALUE 'building_document_shared';--> statement-breakpoint
ALTER TYPE "public"."notification_kind" ADD VALUE 'building_meeting_shared';--> statement-breakpoint
CREATE TABLE "building_health_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"property_id" uuid NOT NULL,
	"period_start" date NOT NULL,
	"taken_at" timestamp with time zone DEFAULT now() NOT NULL,
	"rules_version" integer NOT NULL,
	"levels" jsonb NOT NULL,
	"metrics" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "meeting_id" uuid;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "building_notices" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "building_health_snapshots" ADD CONSTRAINT "building_health_snapshots_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "building_health_snapshots_week_uq" ON "building_health_snapshots" USING btree ("property_id","period_start");--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_meeting_id_building_meetings_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."building_meetings"("id") ON DELETE cascade ON UPDATE no action;