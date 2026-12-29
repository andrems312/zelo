CREATE TABLE "renovation_rooms" (
	"renovation_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	CONSTRAINT "renovation_rooms_renovation_id_room_id_pk" PRIMARY KEY("renovation_id","room_id")
);
--> statement-breakpoint
CREATE TABLE "renovations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"property_id" uuid NOT NULL,
	"title" text NOT NULL,
	"scope" text,
	"category" text DEFAULT 'finishes' NOT NULL,
	"status" text DEFAULT 'planning' NOT NULL,
	"planned_start_on" date,
	"planned_end_on" date,
	"started_on" date,
	"finished_on" date,
	"budget_cents" bigint,
	"provider_id" uuid,
	"technical_name" text,
	"technical_registry" text,
	"art_number" text,
	"art_document_id" uuid,
	"condo_approval" text DEFAULT 'not_needed' NOT NULL,
	"condo_document_id" uuid,
	"condo_decided_on" date,
	"record_id" uuid,
	"notes" text,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "attachments" DROP CONSTRAINT "attachments_single_owner";--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "renovation_id" uuid;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "stage" text;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "renovation_id" uuid;--> statement-breakpoint
ALTER TABLE "service_records" ADD COLUMN "renovation_id" uuid;--> statement-breakpoint
ALTER TABLE "renovation_rooms" ADD CONSTRAINT "renovation_rooms_renovation_id_renovations_id_fk" FOREIGN KEY ("renovation_id") REFERENCES "public"."renovations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "renovation_rooms" ADD CONSTRAINT "renovation_rooms_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "renovations" ADD CONSTRAINT "renovations_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "renovations" ADD CONSTRAINT "renovations_provider_id_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."providers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "renovations" ADD CONSTRAINT "renovations_art_document_id_property_documents_id_fk" FOREIGN KEY ("art_document_id") REFERENCES "public"."property_documents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "renovations" ADD CONSTRAINT "renovations_condo_document_id_property_documents_id_fk" FOREIGN KEY ("condo_document_id") REFERENCES "public"."property_documents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "renovations" ADD CONSTRAINT "renovations_record_id_service_records_id_fk" FOREIGN KEY ("record_id") REFERENCES "public"."service_records"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "renovations" ADD CONSTRAINT "renovations_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "renovation_rooms_room_idx" ON "renovation_rooms" USING btree ("room_id");--> statement-breakpoint
CREATE INDEX "renovations_property_idx" ON "renovations" USING btree ("property_id");--> statement-breakpoint
CREATE UNIQUE INDEX "renovations_record_unique" ON "renovations" USING btree ("record_id");--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_renovation_id_renovations_id_fk" FOREIGN KEY ("renovation_id") REFERENCES "public"."renovations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_renovation_id_renovations_id_fk" FOREIGN KEY ("renovation_id") REFERENCES "public"."renovations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_records" ADD CONSTRAINT "service_records_renovation_id_renovations_id_fk" FOREIGN KEY ("renovation_id") REFERENCES "public"."renovations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attachments_renovation_idx" ON "attachments" USING btree ("renovation_id");--> statement-breakpoint
CREATE INDEX "service_records_renovation_idx" ON "service_records" USING btree ("renovation_id");--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_single_owner" CHECK (num_nonnulls("attachments"."record_id", "attachments"."equipment_id", "attachments"."document_id", "attachments"."issue_id", "attachments"."renovation_id") = 1);