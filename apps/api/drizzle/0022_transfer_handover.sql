DROP INDEX "property_invites_one_transfer";--> statement-breakpoint
ALTER TABLE "property_invites" ADD COLUMN "declined_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "property_invites" ADD COLUMN "dossier_id" uuid;--> statement-breakpoint
ALTER TABLE "property_invites" ADD COLUMN "handover" jsonb;--> statement-breakpoint
ALTER TABLE "property_invites" ADD CONSTRAINT "property_invites_dossier_id_dossiers_id_fk" FOREIGN KEY ("dossier_id") REFERENCES "public"."dossiers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "property_invites_one_transfer" ON "property_invites" USING btree ("property_id") WHERE "property_invites"."kind" = 'transfer' and "property_invites"."accepted_at" is null and "property_invites"."revoked_at" is null and "property_invites"."declined_at" is null;