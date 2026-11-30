CREATE TABLE "petty_cash_claims" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" text NOT NULL,
	"fund_id" uuid NOT NULL,
	"request_date" date NOT NULL,
	"total" numeric(16, 2) NOT NULL,
	"vat" numeric(16, 2) DEFAULT '0.00' NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text DEFAULT '' NOT NULL,
	"paid_on" date,
	"pay_method" text,
	"paid_by" uuid,
	"requested_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "petty_cash_funds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" text NOT NULL,
	"name" text NOT NULL,
	"custodian_id" uuid NOT NULL,
	"project_id" uuid,
	"amount" numeric(16, 2) NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"opened_on" date NOT NULL,
	"open_method" text DEFAULT 'CASH' NOT NULL,
	"closed_on" date,
	"close_method" text,
	"note" text DEFAULT '' NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "petty_cash_vouchers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" text NOT NULL,
	"fund_id" uuid NOT NULL,
	"project_id" uuid,
	"spent_on" date NOT NULL,
	"description" text NOT NULL,
	"paid_to" text DEFAULT '' NOT NULL,
	"amount" numeric(16, 2) NOT NULL,
	"vat" numeric(16, 2) DEFAULT '0.00' NOT NULL,
	"evidence" text DEFAULT 'RECEIPT' NOT NULL,
	"reference" text DEFAULT '' NOT NULL,
	"substitute_id" uuid,
	"claim_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "petty_cash_claims" ADD CONSTRAINT "petty_cash_claims_fund_id_petty_cash_funds_id_fk" FOREIGN KEY ("fund_id") REFERENCES "public"."petty_cash_funds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_claims" ADD CONSTRAINT "petty_cash_claims_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_claims" ADD CONSTRAINT "petty_cash_claims_paid_by_users_id_fk" FOREIGN KEY ("paid_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_claims" ADD CONSTRAINT "petty_cash_claims_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_funds" ADD CONSTRAINT "petty_cash_funds_custodian_id_users_id_fk" FOREIGN KEY ("custodian_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_funds" ADD CONSTRAINT "petty_cash_funds_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_funds" ADD CONSTRAINT "petty_cash_funds_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_vouchers" ADD CONSTRAINT "petty_cash_vouchers_fund_id_petty_cash_funds_id_fk" FOREIGN KEY ("fund_id") REFERENCES "public"."petty_cash_funds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_vouchers" ADD CONSTRAINT "petty_cash_vouchers_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_vouchers" ADD CONSTRAINT "petty_cash_vouchers_substitute_id_receipt_substitutes_id_fk" FOREIGN KEY ("substitute_id") REFERENCES "public"."receipt_substitutes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_vouchers" ADD CONSTRAINT "petty_cash_vouchers_claim_id_petty_cash_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."petty_cash_claims"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_vouchers" ADD CONSTRAINT "petty_cash_vouchers_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "petty_cash_claims_number_idx" ON "petty_cash_claims" USING btree ("number");--> statement-breakpoint
CREATE INDEX "petty_cash_claims_fund_idx" ON "petty_cash_claims" USING btree ("fund_id");--> statement-breakpoint
CREATE UNIQUE INDEX "petty_cash_funds_number_idx" ON "petty_cash_funds" USING btree ("number");--> statement-breakpoint
CREATE INDEX "petty_cash_funds_custodian_idx" ON "petty_cash_funds" USING btree ("custodian_id");--> statement-breakpoint
CREATE UNIQUE INDEX "petty_cash_vouchers_number_idx" ON "petty_cash_vouchers" USING btree ("number");--> statement-breakpoint
CREATE INDEX "petty_cash_vouchers_fund_idx" ON "petty_cash_vouchers" USING btree ("fund_id");--> statement-breakpoint
CREATE INDEX "petty_cash_vouchers_claim_idx" ON "petty_cash_vouchers" USING btree ("claim_id");--> statement-breakpoint
-- เงินสดย่อย gets its own asset account for the float, unless the chart already marks one
INSERT INTO "gl_accounts" ("code", "name", "type", "system_key", "sort")
SELECT '1115', 'เงินสดย่อย', 'ASSET', 'PETTY_CASH', 5
WHERE NOT EXISTS (SELECT 1 FROM "gl_accounts" WHERE "system_key" = 'PETTY_CASH')
  AND NOT EXISTS (SELECT 1 FROM "gl_accounts" WHERE "code" = '1115');--> statement-breakpoint
UPDATE "gl_accounts" SET "system_key" = 'PETTY_CASH', "updated_at" = now()
WHERE "code" = '1115' AND "system_key" IS NULL
  AND NOT EXISTS (SELECT 1 FROM "gl_accounts" WHERE "system_key" = 'PETTY_CASH');
