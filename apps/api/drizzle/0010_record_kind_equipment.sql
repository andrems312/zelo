ALTER TABLE "service_records" ADD COLUMN "kind" text;--> statement-breakpoint
ALTER TABLE "service_records" ADD COLUMN "equipment_id" uuid;--> statement-breakpoint
ALTER TABLE "service_records" ADD CONSTRAINT "service_records_equipment_id_equipment_id_fk" FOREIGN KEY ("equipment_id") REFERENCES "public"."equipment"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "service_records_equipment_idx" ON "service_records" USING btree ("equipment_id");--> statement-breakpoint
-- Registros vindos do plano já são manutenção; os avulsos antigos ficam sem tipo até a pessoa classificar.
UPDATE "service_records" SET "kind" = 'maintenance' WHERE "planned" = true;
