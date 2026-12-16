ALTER TYPE "public"."notification_kind" ADD VALUE 'document_expiring';--> statement-breakpoint
ALTER TYPE "public"."notification_kind" ADD VALUE 'document_expired';--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "document_id" uuid;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_document_id_property_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."property_documents"("id") ON DELETE cascade ON UPDATE no action;