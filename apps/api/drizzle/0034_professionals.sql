ALTER TYPE "public"."member_role" ADD VALUE 'professional';--> statement-breakpoint
CREATE TABLE "professional_profiles" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"profession" text NOT NULL,
	"council" text DEFAULT 'none' NOT NULL,
	"registry_number" text,
	"registry_state" text,
	"company" text,
	"phone" text,
	"specialties" text,
	"connect_code" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "inspection_items" ADD COLUMN "risk" text;--> statement-breakpoint
ALTER TABLE "inspection_items" ADD COLUMN "issue_id" uuid;--> statement-breakpoint
ALTER TABLE "inspections" ADD COLUMN "technical_registry" text;--> statement-breakpoint
ALTER TABLE "inspections" ADD COLUMN "art_number" text;--> statement-breakpoint
ALTER TABLE "service_records" ADD COLUMN "technical_name" text;--> statement-breakpoint
ALTER TABLE "service_records" ADD COLUMN "technical_registry" text;--> statement-breakpoint
ALTER TABLE "service_records" ADD COLUMN "art_number" text;--> statement-breakpoint
ALTER TABLE "professional_profiles" ADD CONSTRAINT "professional_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "professional_profiles_code_unique" ON "professional_profiles" USING btree ("connect_code");--> statement-breakpoint
ALTER TABLE "inspection_items" ADD CONSTRAINT "inspection_items_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE set null ON UPDATE no action;