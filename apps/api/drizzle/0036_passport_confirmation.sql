ALTER TABLE "properties" ADD COLUMN "data_confirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "data_confirmed_by_id" uuid;--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_data_confirmed_by_id_users_id_fk" FOREIGN KEY ("data_confirmed_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;