ALTER TYPE "public"."member_role" ADD VALUE 'tenant';--> statement-breakpoint
ALTER TYPE "public"."notification_kind" ADD VALUE 'rent_overdue';--> statement-breakpoint
CREATE TABLE "inspection_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"inspection_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"room_id" uuid,
	"room_name" text NOT NULL,
	"label" text NOT NULL,
	"condition" text,
	"notes" text,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inspections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"property_id" uuid NOT NULL,
	"lease_id" uuid,
	"kind" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"performed_on" date NOT NULL,
	"inspector_name" text,
	"notes" text,
	"fingerprint" text,
	"finalized_at" timestamp with time zone,
	"finalized_by_id" uuid,
	"tenant_ack_at" timestamp with time zone,
	"tenant_ack_by_id" uuid,
	"tenant_ack_note" text,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "leases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"property_id" uuid NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"tenant_name" text NOT NULL,
	"tenant_email" text,
	"tenant_phone" text,
	"tenant_user_id" uuid,
	"starts_on" date NOT NULL,
	"ends_on" date,
	"first_due_on" date NOT NULL,
	"rent_steps" jsonb NOT NULL,
	"adjustment_index" text DEFAULT 'igpm' NOT NULL,
	"adjustment_notes" text,
	"guarantee_kind" text DEFAULT 'none' NOT NULL,
	"guarantee_cents" bigint,
	"guarantee_notes" text,
	"contract_document_id" uuid,
	"notes" text,
	"ended_on" date,
	"end_reason" text,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "attachments" DROP CONSTRAINT "attachments_single_owner";--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "inspection_item_id" uuid;--> statement-breakpoint
ALTER TABLE "incomes" ADD COLUMN "lease_id" uuid;--> statement-breakpoint
ALTER TABLE "incomes" ADD COLUMN "ref_month" text;--> statement-breakpoint
ALTER TABLE "maintenance_tasks" ADD COLUMN "tenant_duty" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "lease_id" uuid;--> statement-breakpoint
ALTER TABLE "property_invites" ADD COLUMN "lease_id" uuid;--> statement-breakpoint
ALTER TABLE "inspection_items" ADD CONSTRAINT "inspection_items_inspection_id_inspections_id_fk" FOREIGN KEY ("inspection_id") REFERENCES "public"."inspections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspection_items" ADD CONSTRAINT "inspection_items_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspection_items" ADD CONSTRAINT "inspection_items_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspections" ADD CONSTRAINT "inspections_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspections" ADD CONSTRAINT "inspections_lease_id_leases_id_fk" FOREIGN KEY ("lease_id") REFERENCES "public"."leases"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspections" ADD CONSTRAINT "inspections_finalized_by_id_users_id_fk" FOREIGN KEY ("finalized_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspections" ADD CONSTRAINT "inspections_tenant_ack_by_id_users_id_fk" FOREIGN KEY ("tenant_ack_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspections" ADD CONSTRAINT "inspections_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leases" ADD CONSTRAINT "leases_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leases" ADD CONSTRAINT "leases_tenant_user_id_users_id_fk" FOREIGN KEY ("tenant_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leases" ADD CONSTRAINT "leases_contract_document_id_property_documents_id_fk" FOREIGN KEY ("contract_document_id") REFERENCES "public"."property_documents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leases" ADD CONSTRAINT "leases_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inspection_items_inspection_idx" ON "inspection_items" USING btree ("inspection_id","position");--> statement-breakpoint
CREATE INDEX "inspections_property_idx" ON "inspections" USING btree ("property_id","performed_on");--> statement-breakpoint
CREATE INDEX "inspections_lease_idx" ON "inspections" USING btree ("lease_id");--> statement-breakpoint
CREATE INDEX "leases_property_idx" ON "leases" USING btree ("property_id");--> statement-breakpoint
CREATE UNIQUE INDEX "leases_one_active" ON "leases" USING btree ("property_id") WHERE "leases"."status" = 'active';--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_inspection_item_id_inspection_items_id_fk" FOREIGN KEY ("inspection_item_id") REFERENCES "public"."inspection_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incomes" ADD CONSTRAINT "incomes_lease_id_leases_id_fk" FOREIGN KEY ("lease_id") REFERENCES "public"."leases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_lease_id_leases_id_fk" FOREIGN KEY ("lease_id") REFERENCES "public"."leases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_invites" ADD CONSTRAINT "property_invites_lease_id_leases_id_fk" FOREIGN KEY ("lease_id") REFERENCES "public"."leases"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attachments_inspection_item_idx" ON "attachments" USING btree ("inspection_item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "incomes_lease_month_unique" ON "incomes" USING btree ("lease_id","ref_month") WHERE "incomes"."lease_id" is not null;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_single_owner" CHECK (num_nonnulls("attachments"."record_id", "attachments"."equipment_id", "attachments"."document_id", "attachments"."issue_id", "attachments"."renovation_id", "attachments"."inspection_item_id") = 1);