import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z as z4 } from 'zod/v4';
import { z } from 'zod';
import { DomainError } from '@/domain/errors';

/**
 * Reads a purchase order PDF (pages rendered to images in the browser) into the materials it lists,
 * so goods bought before the system was in use can be received into stock. Nothing is saved here:
 * the lines fill the stock receipt form, where the user checks them before saving.
 */

export const PO_PDF_MODEL = 'claude-opus-5-5';
export const PO_PDF_MAX_PAGES = 8;
const MAX_IMAGE_BASE64 = 6_800_000;

const poLineSchema = z4.object({
  name: z4.string().describe('Material / item name exactly as written on the PO, with size or spec'),
  quantity: z4.number().describe('Quantity ordered on this line'),
  unit: z4.string().describe('Unit as written, in Thai when the PO is Thai, e.g. ถุง, ก้อน, เส้น, ม., ตร.ม., ชุด'),
  unitPrice: z4.number().describe('Price per unit before discount, 0 when not shown'),
  itemCode: z4.string().describe('Item code / SKU printed on the line, or empty'),
});

const poSchema = z4.object({
  poNumber: z4.string().describe('PO number (เลขที่ใบสั่งซื้อ), or empty'),
  date: z4.string().describe('PO date as YYYY-MM-DD in the Christian calendar (convert พ.ศ. by subtracting 543), or empty'),
  vendor: z4.string().describe('Seller / supplier company name (ผู้ขาย), not the buyer, or empty'),
  project: z4.string().describe('Project / site name or code the PO is for (โครงการ, หน้างาน, สถานที่ส่ง), or empty'),
  lines: z4.array(poLineSchema),
});

const resultSchema = z4.object({
  orders: z4.array(poSchema).describe('One entry per purchase order found; a PO running over several pages is one entry'),
  warnings: z4.array(z4.string()).describe('Thai notes on anything unreadable or unclear'),
});

export type PoPdfResult = z4.infer<typeof resultSchema>;
export type PoPdfOrder = z4.infer<typeof poSchema>;

const SYSTEM = `You read Thai and English purchase orders (ใบสั่งซื้อ / Purchase Order) for a Thai construction company, so the materials on them can be entered into stock.

For each purchase order in the images, give its number, date, the seller (ผู้ขาย / Supplier, never the buyer บริษัท เค เทคโนโลยี โซลูชั่น), the project or site it is for, and every item line.
- Copy item names as printed, keeping size and spec ("ปูนซีเมนต์ปอร์ตแลนด์ ตราช้าง 50 กก.", "เหล็กข้ออ้อย DB12 ยาว 10 ม.").
- quantity and unit come from the quantity column of that line. Numbers like 1,250.00 mean one thousand two hundred fifty.
- Skip lines that are not goods: subtotal, discount, VAT, total, transport/delivery charges, notes and signatures.
- A PO continued over several pages is one order: put all its lines together.
- A file often holds the PO followed by its attachments: the seller's quotation (ใบเสนอราคา), a material request (ใบสั่งวัสดุ / ใบขอซื้อ / PR) that may list more items than were bought, delivery notes. Those repeat or differ from the PO: take the lines from the purchase order pages only, and never add attachment lines to an order.
- Only when the file holds no purchase order at all (e.g. only a quotation or invoice) list the goods lines of that document as one order, and say what the document is in warnings.
- The project is often a code like K69-003 (เลขที่โครงการ / Project No.) with the site name; give both when shown, e.g. "K69-003 ศูนย์พักพิงสัตว์ไร้บ้าน".
- Do not invent lines. If a number cannot be read, give your best reading and say so in warnings.`;

const imageSchema = z
  .string()
  .min(1)
  .max(MAX_IMAGE_BASE64, 'รูปหน้ากระดาษใหญ่เกินไป')
  .regex(/^[A-Za-z0-9+/=]+$/, 'รูปหน้ากระดาษไม่ถูกต้อง');

const inputSchema = z.object({
  fileName: z.string().max(300).default(''),
  pages: z.object(Object.fromEntries(Array.from({ length: PO_PDF_MAX_PAGES }, (_, i) => [`p${i + 1}`, imageSchema.optional()]))).strict(),
});

/** Page images as an object (p1, p2 …): server actions refuse arrays of large strings poorly */
export type PoPdfInput = z.input<typeof inputSchema>;
export type PoPdfReader = (images: string[], fileName: string) => Promise<PoPdfResult>;

export const isPoPdfReadConfigured = () => Boolean(process.env.ANTHROPIC_API_KEY);

let client: Anthropic | null = null;
const getClient = () => (client ??= new Anthropic({ timeout: 5 * 60 * 1000, maxRetries: 2 }));

export const claudePoReader: PoPdfReader = async (images, fileName) => {
  if (!isPoPdfReadConfigured()) {
    throw new DomainError('AI_NOT_CONFIGURED', 'ยังไม่ได้ตั้งค่า AI อ่านเอกสาร (ANTHROPIC_API_KEY) กรุณาแจ้งผู้ดูแลระบบ', 400);
  }
  let response;
  try {
    response = await getClient().beta.messages.parse({
      model: PO_PDF_MODEL,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'medium', format: betaZodOutputFormat(resultSchema) },
      system: SYSTEM,
      messages: [
        {
          role: 'user',
          content: [
            ...images.flatMap((data, i) => [
              { type: 'text' as const, text: `Page ${i + 1}:` },
              { type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/jpeg' as const, data } },
            ]),
            { type: 'text', text: `${fileName ? `File name: ${fileName}\n` : ''}List the purchase orders and their item lines.` },
          ],
        },
      ],
    });
  } catch (err) {
    console.error('PO PDF read failed', err);
    if (err instanceof Anthropic.AuthenticationError) {
      throw new DomainError('AI_NOT_CONFIGURED', 'API key ของ AI ไม่ถูกต้อง กรุณาแจ้งผู้ดูแลระบบ', 400);
    }
    if (err instanceof Anthropic.RateLimitError) throw new DomainError('AI_BUSY', 'AI มีคิวเต็ม กรุณารอสักครู่แล้วลองใหม่', 400);
    throw new DomainError('AI_FAILED', 'อ่านไฟล์ใบสั่งซื้อไม่สำเร็จ กรุณาลองใหม่อีกครั้ง', 400);
  }
  if (response.stop_reason === 'refusal' || !response.parsed_output) {
    throw new DomainError('AI_FAILED', 'อ่านไฟล์ใบสั่งซื้อไม่สำเร็จ กรุณาลองใหม่ หรือกรอกรายการเอง', 400);
  }
  return response.parsed_output;
};

const isoDate = /^\d{4}-\d{2}-\d{2}$/;

/** Reads the pages and keeps only lines that can become stock receipt lines */
export async function readPoPdf(input: PoPdfInput, reader: PoPdfReader = claudePoReader): Promise<PoPdfResult> {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) throw new DomainError('INVALID_PO_PDF', parsed.error.issues[0]!.message);
  const images = Array.from({ length: PO_PDF_MAX_PAGES }, (_, i) => parsed.data.pages[`p${i + 1}`]).filter((x): x is string => !!x);
  if (images.length === 0) throw new DomainError('INVALID_PO_PDF', 'กรุณาเลือกไฟล์ PDF ใบสั่งซื้อ');
  const result = await reader(images, parsed.data.fileName);
  return {
    warnings: result.warnings.map((w) => w.slice(0, 500)).slice(0, 20),
    orders: result.orders
      .map((o) => {
        let date = o.date.trim();
        // A Buddhist-era year slipped through: 2569-12-03 → 2026-12-03
        if (isoDate.test(date) && Number(date.slice(0, 4)) > 2400) date = `${Number(date.slice(0, 4)) - 543}${date.slice(4)}`;
        return {
          poNumber: o.poNumber.trim().slice(0, 100),
          date: isoDate.test(date) ? date : '',
          vendor: o.vendor.trim().slice(0, 300),
          project: o.project.trim().slice(0, 300),
          lines: o.lines
            .filter((l) => l.name.trim() && Number.isFinite(l.quantity) && l.quantity > 0 && l.quantity < 1e9)
            .slice(0, 200)
            .map((l) => ({
              name: l.name.trim().slice(0, 300),
              quantity: l.quantity,
              unit: l.unit.trim().slice(0, 30),
              unitPrice: Number.isFinite(l.unitPrice) && l.unitPrice > 0 ? l.unitPrice : 0,
              itemCode: l.itemCode.trim().slice(0, 60),
            })),
        };
      })
      .filter((o) => o.lines.length > 0),
  };
}
