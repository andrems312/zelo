ALTER TABLE "attachments" DROP CONSTRAINT "attachments_single_owner";--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "expense_id" uuid;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_expense_id_expenses_id_fk" FOREIGN KEY ("expense_id") REFERENCES "public"."expenses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attachments_expense_idx" ON "attachments" USING btree ("expense_id");--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_single_owner" CHECK (num_nonnulls("attachments"."record_id", "attachments"."equipment_id", "attachments"."document_id", "attachments"."issue_id", "attachments"."renovation_id", "attachments"."inspection_item_id", "attachments"."expense_id") = 1);