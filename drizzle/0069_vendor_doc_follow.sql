CREATE TABLE "po_doc_follows" (
	"po_id" uuid PRIMARY KEY NOT NULL,
	"collected_at" timestamp with time zone,
	"collected_by" uuid,
	"closed_at" timestamp with time zone,
	"closed_by" uuid,
	"note" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pv_payment_proofs" (
	"pv_id" uuid PRIMARY KEY NOT NULL,
	"channel" text DEFAULT '' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"sent_by" uuid,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vendor_bill_notices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"po_id" uuid NOT NULL,
	"bill_no" text DEFAULT '' NOT NULL,
	"bill_date" date NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"due_date" date,
	"note" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'WITH_ADMIN' NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"sent_by" uuid,
	"accepted_at" timestamp with time zone,
	"accepted_by" uuid
);
--> statement-breakpoint
ALTER TABLE "po_doc_follows" ADD CONSTRAINT "po_doc_follows_po_id_pos_id_fk" FOREIGN KEY ("po_id") REFERENCES "public"."pos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "po_doc_follows" ADD CONSTRAINT "po_doc_follows_collected_by_users_id_fk" FOREIGN KEY ("collected_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "po_doc_follows" ADD CONSTRAINT "po_doc_follows_closed_by_users_id_fk" FOREIGN KEY ("closed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pv_payment_proofs" ADD CONSTRAINT "pv_payment_proofs_pv_id_pvs_id_fk" FOREIGN KEY ("pv_id") REFERENCES "public"."pvs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pv_payment_proofs" ADD CONSTRAINT "pv_payment_proofs_sent_by_users_id_fk" FOREIGN KEY ("sent_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_bill_notices" ADD CONSTRAINT "vendor_bill_notices_po_id_pos_id_fk" FOREIGN KEY ("po_id") REFERENCES "public"."pos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_bill_notices" ADD CONSTRAINT "vendor_bill_notices_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_bill_notices" ADD CONSTRAINT "vendor_bill_notices_sent_by_users_id_fk" FOREIGN KEY ("sent_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_bill_notices" ADD CONSTRAINT "vendor_bill_notices_accepted_by_users_id_fk" FOREIGN KEY ("accepted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "vendor_bill_notices_po_idx" ON "vendor_bill_notices" USING btree ("po_id");--> statement-breakpoint
CREATE INDEX "vendor_bill_notices_status_idx" ON "vendor_bill_notices" USING btree ("status");--> statement-breakpoint
-- PVs paid before the follow-up began: their proof is not chased
INSERT INTO "pv_payment_proofs" ("pv_id", "channel", "note") SELECT "id", '', 'จ่ายก่อนเริ่มใช้ระบบติดตาม' FROM "pvs" WHERE "status" = 'PAID';--> statement-breakpoint
-- The new menu stays out of sight for everyone whose job does not touch it
UPDATE "users" SET "hidden_menus" = "hidden_menus" || '["PUR_VENDOR_DOCS"]'::jsonb WHERE NOT ("hidden_menus" @> '["PUR_VENDOR_DOCS"]'::jsonb) AND "id" NOT IN (SELECT "user_id" FROM "user_roles" WHERE "role" IN ('PROCUREMENT_ADMIN', 'FINANCE', 'OWNER', 'ADMIN'));
