CREATE TABLE "equipment_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"equipment_id" uuid NOT NULL,
	"user_id" uuid,
	"action" text NOT NULL,
	"changes" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "equipment" ADD COLUMN "retired_on" date;--> statement-breakpoint
ALTER TABLE "equipment" ADD COLUMN "retired_reason" text;--> statement-breakpoint
ALTER TABLE "equipment" ADD COLUMN "retired_note" text;--> statement-breakpoint
ALTER TABLE "equipment" ADD COLUMN "replaced_by_id" uuid;--> statement-breakpoint
ALTER TABLE "equipment_events" ADD CONSTRAINT "equipment_events_equipment_id_equipment_id_fk" FOREIGN KEY ("equipment_id") REFERENCES "public"."equipment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "equipment_events" ADD CONSTRAINT "equipment_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "equipment_events_equipment_idx" ON "equipment_events" USING btree ("equipment_id","created_at");--> statement-breakpoint
ALTER TABLE "equipment" ADD CONSTRAINT "equipment_replaced_by_id_equipment_id_fk" FOREIGN KEY ("replaced_by_id") REFERENCES "public"."equipment"("id") ON DELETE set null ON UPDATE no action;