CREATE TYPE "public"."invite_kind" AS ENUM('member', 'transfer');--> statement-breakpoint
CREATE TABLE "dossiers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"property_id" uuid NOT NULL,
	"code" text NOT NULL,
	"head_hash" text,
	"records_count" integer NOT NULL,
	"include_costs" boolean NOT NULL,
	"include_photos" boolean NOT NULL,
	"storage_key" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "property_invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"property_id" uuid NOT NULL,
	"kind" "invite_kind" NOT NULL,
	"email" text NOT NULL,
	"role" "member_role" NOT NULL,
	"keep_access" boolean DEFAULT false NOT NULL,
	"token_hash" text NOT NULL,
	"invited_by_id" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"accepted_by_id" uuid,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "dossiers" ADD CONSTRAINT "dossiers_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dossiers" ADD CONSTRAINT "dossiers_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_invites" ADD CONSTRAINT "property_invites_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_invites" ADD CONSTRAINT "property_invites_invited_by_id_users_id_fk" FOREIGN KEY ("invited_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_invites" ADD CONSTRAINT "property_invites_accepted_by_id_users_id_fk" FOREIGN KEY ("accepted_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "dossiers_code_unique" ON "dossiers" USING btree ("code");--> statement-breakpoint
CREATE INDEX "dossiers_property_idx" ON "dossiers" USING btree ("property_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "property_invites_token_hash_unique" ON "property_invites" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "property_invites_property_idx" ON "property_invites" USING btree ("property_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "property_invites_one_transfer" ON "property_invites" USING btree ("property_id") WHERE "property_invites"."kind" = 'transfer' and "property_invites"."accepted_at" is null and "property_invites"."revoked_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "property_members_one_owner" ON "property_members" USING btree ("property_id") WHERE "property_members"."role" = 'owner';