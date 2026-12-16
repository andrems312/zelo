CREATE TABLE "backup_copies" (
	"storage_key" text PRIMARY KEY NOT NULL,
	"size_bytes" bigint NOT NULL,
	"copied_at" timestamp with time zone DEFAULT now() NOT NULL
);
