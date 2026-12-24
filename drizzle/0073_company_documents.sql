CREATE TABLE "company_document_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"url" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"uploaded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "company_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "company_document_versions" ADD CONSTRAINT "company_document_versions_document_id_company_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."company_documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "company_document_versions" ADD CONSTRAINT "company_document_versions_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "company_document_versions_no_idx" ON "company_document_versions" USING btree ("document_id","version");--> statement-breakpoint
INSERT INTO "company_documents" ("id", "title", "description") VALUES ('5b0f3c52-6a0e-4d3b-9b57-1f6f0c2a7d01', 'ใบสั่งวัสดุหน้างาน', 'โฟร์แมนเขียนสั่งของที่หน้างาน แล้วแอดมินนำไปคีย์เป็น PR (A4 หน้า-หลัง)');--> statement-breakpoint
INSERT INTO "company_document_versions" ("document_id", "version", "url", "note") VALUES ('5b0f3c52-6a0e-4d3b-9b57-1f6f0c2a7d01', 1, '/company-docs/ktech-material-request-form.pdf', 'ฉบับแรก');
