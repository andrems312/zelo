ALTER TYPE "public"."notification_kind" ADD VALUE 'issue_awaiting_approval';--> statement-breakpoint
ALTER TYPE "public"."notification_kind" ADD VALUE 'issue_scheduled';--> statement-breakpoint
ALTER TYPE "public"."notification_kind" ADD VALUE 'issue_update';--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "property_id" uuid;--> statement-breakpoint
-- Avisos que já existiam: o imóvel vem do assunto (tarefa, equipamento, serviço ou documento).
UPDATE "notifications" n SET "property_id" = COALESCE(
  (SELECT "property_id" FROM "maintenance_tasks" WHERE "id" = n."task_id"),
  (SELECT "property_id" FROM "equipment" WHERE "id" = n."equipment_id"),
  (SELECT "property_id" FROM "service_records" WHERE "id" = n."record_id"),
  (SELECT "property_id" FROM "property_documents" WHERE "id" = n."document_id")
);--> statement-breakpoint
-- Sem assunto, o aviso não teria como ser aberto (não deveria existir: os assuntos apagam os avisos junto).
DELETE FROM "notifications" WHERE "property_id" IS NULL;--> statement-breakpoint
ALTER TABLE "notifications" ALTER COLUMN "property_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "issue_id" uuid;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "data" jsonb;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notifications_unread_idx" ON "notifications" USING btree ("user_id") WHERE "notifications"."read_at" is null;--> statement-breakpoint
CREATE INDEX "notifications_property_idx" ON "notifications" USING btree ("property_id");--> statement-breakpoint
CREATE INDEX "notifications_issue_idx" ON "notifications" USING btree ("issue_id");