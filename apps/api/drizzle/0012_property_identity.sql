ALTER TABLE "properties" ADD COLUMN "street" text;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "street_number" text;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "complement" text;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "neighborhood" text;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "postal_code" text;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "registry_number" text;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "registry_office" text;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "municipal_tax_id" text;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "private_area_m2" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "land_area_m2" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "bedrooms" smallint;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "bathrooms" smallint;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "parking_spaces" smallint;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "builder_name" text;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "development_name" text;