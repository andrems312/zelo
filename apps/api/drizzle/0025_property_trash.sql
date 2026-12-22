ALTER TABLE "properties" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "deleted_by_id" uuid;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "purge_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_deleted_by_id_users_id_fk" FOREIGN KEY ("deleted_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "properties_purge_after_idx" ON "properties" USING btree ("purge_after") WHERE "properties"."deleted_at" is not null;--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_trash_complete" CHECK (("properties"."deleted_at" is null) = ("properties"."purge_after" is null));