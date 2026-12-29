CREATE TABLE "construction_warranties" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"property_id" uuid NOT NULL,
	"system" text NOT NULL,
	"title" text NOT NULL,
	"starts_on" date NOT NULL,
	"months" integer NOT NULL,
	"ends_on" date NOT NULL,
	"source" text,
	"document_id" uuid,
	"conditions" text,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "construction_warranties_months_check" CHECK ("construction_warranties"."months" between 1 and 600)
);
--> statement-breakpoint
CREATE TABLE "construction_warranty_tasks" (
	"warranty_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	CONSTRAINT "construction_warranty_tasks_warranty_id_task_id_pk" PRIMARY KEY("warranty_id","task_id")
);
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "warranty_id" uuid;--> statement-breakpoint
ALTER TABLE "construction_warranties" ADD CONSTRAINT "construction_warranties_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "construction_warranties" ADD CONSTRAINT "construction_warranties_document_id_property_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."property_documents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "construction_warranties" ADD CONSTRAINT "construction_warranties_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "construction_warranty_tasks" ADD CONSTRAINT "construction_warranty_tasks_warranty_id_construction_warranties_id_fk" FOREIGN KEY ("warranty_id") REFERENCES "public"."construction_warranties"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "construction_warranty_tasks" ADD CONSTRAINT "construction_warranty_tasks_task_id_maintenance_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."maintenance_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "construction_warranties_property_idx" ON "construction_warranties" USING btree ("property_id");--> statement-breakpoint
CREATE INDEX "construction_warranties_ends_idx" ON "construction_warranties" USING btree ("ends_on");--> statement-breakpoint
CREATE INDEX "construction_warranty_tasks_task_idx" ON "construction_warranty_tasks" USING btree ("task_id");--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_warranty_id_construction_warranties_id_fk" FOREIGN KEY ("warranty_id") REFERENCES "public"."construction_warranties"("id") ON DELETE cascade ON UPDATE no action;