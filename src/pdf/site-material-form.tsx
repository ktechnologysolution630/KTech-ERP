import React from 'react';
import { Document, Image, Page, StyleSheet, Text, View } from '@react-pdf/renderer';
import { ITEM_GROUPS, UNSORTED_GROUP } from '@/domain/item-groups';
import { GROUP_GAP, groupName, itemHeight, SITE_FORM_COLUMNS, type SiteFormContent, type SiteFormItem } from '@/domain/site-material-form';
import { BRAND } from './form-parts';
import { companyLogo } from './layout';

/** ใบสั่งวัสดุหน้างาน on one side of A4, and the separate sheet that lists the group codes and the things to order */

const mm = (n: number) => (n * 72) / 25.4;
const GRID = '#7a8794';
const ADMIN_TINT = '#eef2f5';
const FORM_LINES = 28;

const s = StyleSheet.create({
  page: { fontFamily: 'Sarabun', fontSize: 9.5, color: '#111111', paddingTop: mm(8), paddingHorizontal: mm(8), paddingBottom: mm(7) },
  bold: { fontWeight: 'bold' },
  row: { flexDirection: 'row' },
  line: { flex: 1, borderBottomWidth: 0.8, borderBottomColor: '#444444', borderStyle: 'dotted', marginLeft: mm(1.5), marginBottom: 2 },
  cell: { borderRightWidth: 0.7, borderBottomWidth: 0.7, borderColor: GRID, justifyContent: 'center', alignItems: 'center', height: '100%' },
  tick: { width: mm(3.6), height: mm(3.6), borderWidth: 0.9, borderColor: '#222222' },
});

function Blank({ label, width, bold = true }: { label: string; width?: number; bold?: boolean }) {
  return (
    <View style={[{ flexDirection: 'row', alignItems: 'flex-end', height: mm(6.8) }, width ? { width: mm(width) } : { flex: 1 }]}>
      <Text style={bold ? s.bold : {}}>{label}</Text>
      <View style={s.line} />
    </View>
  );
}

function SheetHead({ title, companyName, children }: { title: string; companyName: string; children?: React.ReactNode }) {
  const logo = companyLogo();
  return (
    <View style={[s.row, { alignItems: 'center', marginBottom: mm(2) }]}>
      {/* eslint-disable-next-line jsx-a11y/alt-text */}
      {logo && <Image src={logo} style={{ height: mm(15), marginRight: mm(3) }} />}
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 18, fontWeight: 'bold' }}>{title}</Text>
        <Text style={{ fontSize: 9 }}>{companyName}</Text>
      </View>
      {children}
    </View>
  );
}

function CodeBox() {
  return <View style={{ width: mm(3.9), height: mm(5), borderWidth: 0.6, borderColor: '#a5b0ba', marginHorizontal: mm(0.25) }} />;
}

const COLUMNS: { label: string; width?: number }[] = [
  { label: 'ที่', width: 8 },
  { label: 'รหัสกลุ่ม', width: 23 },
  { label: 'รายการ' },
  { label: 'ขนาด / รุ่น / สี', width: 29 },
  { label: 'จำนวน', width: 15 },
  { label: 'หน่วย', width: 16 },
  { label: 'ใช้กับงาน / จุดไหน', width: 34 },
  { label: 'แอดมิน\nคีย์แล้ว', width: 12 },
];
const widthOf = (c: { width?: number }) => (c.width ? { width: mm(c.width) } : { flex: 1 });

function SignBox({ title, lines, tint }: { title: string; lines: string[]; tint?: boolean }) {
  return (
    <View style={[{ flex: tint ? 1.1 : 1, paddingVertical: 3 }, tint ? { backgroundColor: ADMIN_TINT, paddingHorizontal: mm(2) } : {}]}>
      <Text style={s.bold}>{title}</Text>
      {lines.map((l) => (
        <View key={l} style={s.row}>
          <Blank label={l} bold={false} />
        </View>
      ))}
    </View>
  );
}

export function SiteOrderFormPdf({ companyName }: { companyName: string }) {
  return (
    <Document title="ใบสั่งวัสดุหน้างาน">
      <Page size="A4" style={s.page} wrap={false}>
        <SheetHead title="ใบสั่งวัสดุหน้างาน" companyName={companyName}>
          <View>
            <Blank label="เลขที่ใบ" width={52} />
            <Blank label="วันที่" width={52} />
          </View>
        </SheetHead>
        {[
          ['โครงการ', 'วันที่ต้องใช้ของ'],
          ['ส่งของที่', 'ผู้รับของ / โทร.'],
        ].map(([a, b]) => (
          <View key={a} style={[s.row, { gap: mm(5) }]}>
            <Blank label={a!} width={108.5} />
            <Blank label={b!} />
          </View>
        ))}
        <Text style={{ fontSize: 9, marginTop: mm(2.4), marginBottom: mm(1.4) }}>ดูรหัสกลุ่มจากแผ่น “ลิสต์รายการและรหัสกลุ่ม” (ซ้ำบรรทัดบนใส่ ” )</Text>
        <View style={{ borderLeftWidth: 0.7, borderColor: GRID }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', height: mm(9), backgroundColor: BRAND, color: '#ffffff' }}>
            {COLUMNS.map((c) => (
              <Text key={c.label} style={[{ fontSize: 8.8, fontWeight: 'bold', textAlign: 'center' }, widthOf(c)]}>
                {c.label}
              </Text>
            ))}
          </View>
          {Array.from({ length: FORM_LINES }, (_, n) => (
            <View key={n} style={{ flexDirection: 'row', height: mm(6.95) }}>
              {COLUMNS.map((c, i) => (
                <View key={c.label} style={[s.cell, widthOf(c), i === COLUMNS.length - 1 ? { backgroundColor: ADMIN_TINT } : {}]}>
                  {i === 0 && <Text>{n + 1}</Text>}
                  {i === 1 && (
                    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                      <CodeBox />
                      <CodeBox />
                      <Text>-</Text>
                      <CodeBox />
                      <CodeBox />
                    </View>
                  )}
                  {i === COLUMNS.length - 1 && <View style={s.tick} />}
                </View>
              ))}
            </View>
          ))}
        </View>
        <View style={[s.row, { gap: mm(4), marginTop: 'auto' }]}>
          <SignBox title="ผู้สั่ง (โฟร์แมน / หน้างาน)" lines={['ลงชื่อ', 'วันที่']} />
          <SignBox title="ผู้ตรวจ" lines={['ลงชื่อ', 'วันที่']} />
          <SignBox title="สำหรับแอดมิน" lines={['เลขที่ PR ในระบบ', 'ผู้คีย์ / วันที่']} tint />
        </View>
      </Page>
    </Document>
  );
}

function Card({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <View style={{ borderWidth: 0.9, borderColor: BRAND }}>
      <Text style={{ backgroundColor: BRAND, color: '#ffffff', fontSize: 9.6, fontWeight: 'bold', paddingHorizontal: mm(1.5), paddingVertical: 2 }}>{title}</Text>
      {children && <View style={{ paddingHorizontal: mm(1.5), paddingVertical: 3 }}>{children}</View>}
    </View>
  );
}

const groupsIn = (prefix: string) => ITEM_GROUPS.filter((g) => g.code.startsWith(`${prefix}-`) && g.name !== UNSORTED_GROUP);

function CategoryCard({ prefix, columns = 1 }: { prefix: string; columns?: number }) {
  const groups = groupsIn(prefix);
  return (
    <Card title={`${prefix} ${groups[0]?.category ?? ''}`}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
        {groups.map((g) => (
          <View key={g.code} style={{ flexDirection: 'row', width: `${100 / columns}%` }}>
            <Text style={{ fontSize: 9, lineHeight: 1.4, fontWeight: 'bold', width: mm(10) }}>{g.code}</Text>
            <Text style={{ fontSize: 9, lineHeight: 1.4, flex: 1 }}>{g.name}</Text>
          </View>
        ))}
      </View>
    </Card>
  );
}

/** Width in mm shared by an item's name and unit */
const ITEM_WIDTH = 58;

/** One item on one line. Long names get smaller letters; the marks above and below Thai letters take no width. */
function ItemRow({ item, height }: { item: SiteFormItem; height: number }) {
  const letters = `${item.name}  ${item.unit}`.replace(/\p{Mn}/gu, '').length;
  const size = Math.min(9, height * 2.02, mm(ITEM_WIDTH) / (letters * 0.5));
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', height: mm(height) }}>
      <Text style={{ fontSize: size, lineHeight: 1.3, flex: 1 }}>{item.name}</Text>
      <Text style={{ fontSize: size, lineHeight: 1.3, color: '#475569' }}>{item.unit}</Text>
    </View>
  );
}

/** Short enough for the title bar of a column */
const cardName = (code: string) => groupName(code).replace('ส่วนบุคคล', '');

export function SiteItemListPdf({ content, companyName }: { content: SiteFormContent; companyName: string }) {
  const heading = { fontSize: 11, fontWeight: 'bold' as const, marginTop: mm(3.5), marginBottom: mm(1.6) };
  return (
    <Document title="ลิสต์รายการและรหัสกลุ่ม">
      <Page size="A4" style={s.page}>
        <SheetHead title="ลิสต์รายการและรหัสกลุ่ม" companyName={`${companyName} · ใช้คู่กับใบสั่งวัสดุหน้างาน`} />
        <Text style={[heading, { marginTop: mm(1) }]}>วัสดุก่อสร้าง ครุภัณฑ์ และงานเตรียมการ</Text>
        <View style={{ gap: mm(2.4) }}>
          {[
            ['10', '20', '30'],
            ['40', '50', '60'],
          ].map((row) => (
            <View key={row[0]} style={[s.row, { gap: mm(2.4), alignItems: 'flex-start' }]}>
              {row.map((p) => (
                <View key={p} style={{ flex: 1 }}>
                  <CategoryCard prefix={p} />
                </View>
              ))}
            </View>
          ))}
          <CategoryCard prefix="80" columns={2} />
        </View>
        <Text style={heading}>90 ของใช้หน้างาน (หมวด อื่น)</Text>
        <View style={[s.row, { gap: mm(2.4), alignItems: 'flex-start' }]}>
          {SITE_FORM_COLUMNS.map((codes, c) => (
            <View key={codes[0]} style={{ flex: 1, gap: mm(GROUP_GAP) }}>
              {codes.map((code) => {
                const items = content[code] ?? [];
                return (
                  <Card key={code} title={`${code} ${cardName(code)}`}>
                    {items.length > 0 && items.map((item, i) => <ItemRow key={i} item={item} height={itemHeight(content, c)} />)}
                  </Card>
                );
              })}
            </View>
          ))}
        </View>
      </Page>
    </Document>
  );
}
