ALTER TYPE "public"."property_kind" ADD VALUE 'building';--> statement-breakpoint
CREATE TABLE "building_units" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"building_id" uuid NOT NULL,
	"label" text NOT NULL,
	"block" text,
	"floor" text,
	"unit_property_id" uuid,
	"linked_at" timestamp with time zone,
	"linked_by_id" uuid,
	"link_code_hash" text,
	"link_code_created_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "building_unit_id" uuid;--> statement-breakpoint
ALTER TABLE "property_documents" ADD COLUMN "residents_visible" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "building_units" ADD CONSTRAINT "building_units_building_id_properties_id_fk" FOREIGN KEY ("building_id") REFERENCES "public"."properties"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "building_units" ADD CONSTRAINT "building_units_unit_property_id_properties_id_fk" FOREIGN KEY ("unit_property_id") REFERENCES "public"."properties"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "building_units" ADD CONSTRAINT "building_units_linked_by_id_users_id_fk" FOREIGN KEY ("linked_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "building_units_building_idx" ON "building_units" USING btree ("building_id");--> statement-breakpoint
CREATE UNIQUE INDEX "building_units_name_uq" ON "building_units" USING btree ("building_id",coalesce(lower("block"), ''),lower("label"));--> statement-breakpoint
CREATE UNIQUE INDEX "building_units_unit_property_uq" ON "building_units" USING btree ("unit_property_id") WHERE "building_units"."unit_property_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "building_units_code_uq" ON "building_units" USING btree ("link_code_hash") WHERE "building_units"."link_code_hash" is not null;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_building_unit_id_building_units_id_fk" FOREIGN KEY ("building_unit_id") REFERENCES "public"."building_units"("id") ON DELETE set null ON UPDATE no action;