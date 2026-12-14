ALTER TABLE "po_doc_follows" ADD COLUMN "sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "po_doc_follows" ADD COLUMN "sent_by" uuid;--> statement-breakpoint
ALTER TABLE "po_doc_follows" ADD COLUMN "sent_note" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "po_doc_follows" ADD CONSTRAINT "po_doc_follows_sent_by_users_id_fk" FOREIGN KEY ("sent_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;