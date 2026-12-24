-- ใบสั่งวัสดุหน้างาน becomes one page of blank lines; its codes and items move to a sheet of their own.
-- Both new versions are drawn by the system when opened. The list takes over the items already edited in the app.
INSERT INTO "company_documents" ("id", "title", "description", "template", "created_at")
SELECT '5b0f3c52-6a0e-4d3b-9b57-1f6f0c2a7d02', 'ลิสต์รายการและรหัสกลุ่ม', 'ติดไว้ที่หน้างาน ใช้ดูรหัสกลุ่มและรายการของตอนเขียนใบสั่งวัสดุหน้างาน', 'SITE_ITEM_LIST',
	coalesce((SELECT "created_at" + interval '1 second' FROM "company_documents" WHERE "id" = '5b0f3c52-6a0e-4d3b-9b57-1f6f0c2a7d01'), now());--> statement-breakpoint
INSERT INTO "company_document_versions" ("id", "document_id", "version", "url", "note", "content")
VALUES ('5b0f3c52-6a0e-4d3b-9b57-1f6f0c2a7e02', '5b0f3c52-6a0e-4d3b-9b57-1f6f0c2a7d02', 1, '/api/company-documents/5b0f3c52-6a0e-4d3b-9b57-1f6f0c2a7e02', 'ฉบับแรก แยกจากใบสั่งวัสดุหน้างาน',
	(SELECT "content" FROM "company_document_versions" WHERE "document_id" = '5b0f3c52-6a0e-4d3b-9b57-1f6f0c2a7d01' AND "content" IS NOT NULL ORDER BY "version" DESC LIMIT 1));--> statement-breakpoint
INSERT INTO "company_document_versions" ("id", "document_id", "version", "url", "note")
SELECT '5b0f3c52-6a0e-4d3b-9b57-1f6f0c2a7e01', "document_id", max("version") + 1, '/api/company-documents/5b0f3c52-6a0e-4d3b-9b57-1f6f0c2a7e01', 'เหลือหน้าเดียว มีแต่ช่องให้กรอก'
FROM "company_document_versions" WHERE "document_id" = '5b0f3c52-6a0e-4d3b-9b57-1f6f0c2a7d01' GROUP BY "document_id";--> statement-breakpoint
UPDATE "company_documents" SET "template" = 'SITE_ORDER_FORM', "description" = 'โฟร์แมนเขียนสั่งของที่หน้างาน แล้วแอดมินนำไปคีย์เป็น PR (A4 หน้าเดียว ใช้คู่กับลิสต์รายการและรหัสกลุ่ม)' WHERE "id" = '5b0f3c52-6a0e-4d3b-9b57-1f6f0c2a7d01';
