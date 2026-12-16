ALTER TABLE "service_records" ADD COLUMN "planned" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Registros que já existiam: os que vieram de uma tarefa do plano são preventivos.
UPDATE "service_records" SET "planned" = true WHERE "task_id" IS NOT NULL OR "completion_id" IS NOT NULL;
