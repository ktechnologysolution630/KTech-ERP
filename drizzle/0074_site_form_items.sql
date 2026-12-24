ALTER TABLE "company_document_versions" ADD COLUMN "content" jsonb;--> statement-breakpoint
ALTER TABLE "company_documents" ADD COLUMN "template" text;--> statement-breakpoint
UPDATE "company_documents" SET "template" = 'SITE_MATERIAL' WHERE "id" = '5b0f3c52-6a0e-4d3b-9b57-1f6f0c2a7d01';