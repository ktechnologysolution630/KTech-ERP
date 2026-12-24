import React from 'react';
import { Document, Image, Page, StyleSheet, Text, View } from '@react-pdf/renderer';
import { ITEM_GROUPS, UNSORTED_GROUP } from '@/domain/item-groups';
import { groupName, layoutSiteForm, type SiteFormContent } from '@/domain/site-material-form';
import { BRAND } from './form-parts';
import { companyLogo } from './layout';

/** ใบสั่งวัสดุหน้างาน, A4 both sides: blank lines for materials in front, things to tick by group behind */

const mm = (n: number) => (n * 72) / 25.4;
const GRID = '#7a8794';
const ADMIN_TINT = '#eef2f5';
const FRONT_LINES = 23;
const KEY_CATEGORIES = ['10', '20', '30', '40', '50'];
const KEY_WIDTHS = [1, 1.02, 0.95, 1.12, 1.1];

const s = StyleSheet.create({
  page: { fontFamily: 'Sarabun', fontSize: 9.5, color: '#111111', paddingTop: mm(8), paddingHorizontal: mm(8), paddingBottom: mm(6) },
  bold: { fontWeight: 'bold' },
  row: { flexDirection: 'row' },
  field: { flexDirection: 'row', alignItems: 'flex-end', height: mm(6.4) },
  line: { flex: 1, borderBottomWidth: 0.8, borderBottomColor: '#444444', borderStyle: 'dotted', marginLeft: mm(1.5), marginBottom: 2 },
  section: { flexDirection: 'row', alignItems: 'flex-end', marginBottom: mm(1.6) },
  sectionTitle: { fontSize: 11, fontWeight: 'bold' },
  sectionHint: { fontSize: 9, marginLeft: 4 },
  head: { backgroundColor: BRAND, color: '#ffffff', flexDirection: 'row', alignItems: 'center' },
  cell: { borderRightWidth: 0.7, borderBottomWidth: 0.7, borderColor: GRID, justifyContent: 'center', height: '100%' },
  tick: { width: mm(3.6), height: mm(3.6), borderWidth: 0.9, borderColor: '#222222' },
});

function Blank({ label, width, bold = true }: { label: string; width?: number; bold?: boolean }) {
  return (
    <View style={[s.field, width ? { width: mm(width) } : { flex: 1 }]}>
      <Text style={bold ? s.bold : {}}>{label}</Text>
      <View style={s.line} />
    </View>
  );
}

/** The แอดมินคีย์แล้ว box at the end of every line */
function AdminTick({ width }: { width: number }) {
  return (
    <View style={[s.cell, { width: mm(width), backgroundColor: ADMIN_TINT, alignItems: 'center' }]}>
      <View style={s.tick} />
    </View>
  );
}

function CodeBox() {
  return <View style={{ width: mm(3.9), height: mm(5), borderWidth: 0.6, borderColor: '#a5b0ba', marginHorizontal: mm(0.25) }} />;
}

/** Codes and names of the building material groups, for the รหัสกลุ่ม column */
function GroupKey() {
  return (
    <View style={[s.row, { borderWidth: 0.9, borderColor: BRAND, marginBottom: mm(2.4) }]}>
      {KEY_CATEGORIES.map((cat, i) => {
        const groups = ITEM_GROUPS.filter((g) => g.code.startsWith(`${cat}-`) && g.name !== UNSORTED_GROUP);
        return (
          <View key={cat} style={{ flex: KEY_WIDTHS[i], borderLeftWidth: i ? 0.6 : 0, borderColor: BRAND, paddingBottom: 3 }}>
            <View style={[s.head, { height: mm(4.8), paddingHorizontal: mm(1), marginBottom: 1.5 }]}>
              <Text style={{ fontSize: 8.2, fontWeight: 'bold' }}>{`${cat} ${groups[0]?.category ?? ''}`}</Text>
            </View>
            {groups.map((g) => (
              <View key={g.code} style={{ flexDirection: 'row', paddingHorizontal: mm(1) }}>
                <Text style={{ fontSize: 7.4, lineHeight: 1.28, fontWeight: 'bold', width: mm(8) }}>{g.code}</Text>
                <Text style={{ fontSize: 7.4, lineHeight: 1.28 }}>{g.name}</Text>
              </View>
            ))}
          </View>
        );
      })}
    </View>
  );
}

const FRONT_COLUMNS: { label: string; width?: number }[] = [
  { label: 'ที่', width: 8 },
  { label: 'รหัสกลุ่ม', width: 23 },
  { label: 'รายการ' },
  { label: 'ขนาด / รุ่น / สี', width: 29 },
  { label: 'จำนวน', width: 15 },
  { label: 'หน่วย', width: 16 },
  { label: 'ใช้กับงาน / จุดไหน', width: 34 },
  { label: 'แอดมิน\nคีย์แล้ว', width: 12 },
];

function FrontTable() {
  return (
    <View style={{ borderLeftWidth: 0.7, borderColor: GRID }}>
      <View style={[s.head, { height: mm(9) }]}>
        {FRONT_COLUMNS.map((c) => (
          <Text key={c.label} style={[{ fontSize: 8.8, fontWeight: 'bold', textAlign: 'center' }, c.width ? { width: mm(c.width) } : { flex: 1 }]}>
            {c.label}
          </Text>
        ))}
      </View>
      {Array.from({ length: FRONT_LINES }, (_, n) => (
        <View key={n} style={{ flexDirection: 'row', height: mm(6.9) }}>
          {FRONT_COLUMNS.slice(0, -1).map((c, i) => (
            <View key={c.label} style={[s.cell, { alignItems: 'center' }, c.width ? { width: mm(c.width) } : { flex: 1 }]}>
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
            </View>
          ))}
          <AdminTick width={12} />
        </View>
      ))}
    </View>
  );
}

function GroupHead({ code, name }: { code: string; name: string }) {
  const label = { fontSize: 8, textAlign: 'center' as const };
  return (
    <View style={[s.head, { height: mm(5.8) }]}>
      <Text style={{ flex: 1, fontSize: 9.4, fontWeight: 'bold', paddingLeft: mm(1.5) }}>{`${code}   ${name}`}</Text>
      <Text style={[label, { width: mm(13) }]}>จำนวน</Text>
      <Text style={[label, { width: mm(13) }]}>หน่วย</Text>
      <Text style={[label, { width: mm(8), fontSize: 7.2 }]}>คีย์แล้ว</Text>
    </View>
  );
}

function ItemRow({ name = '', unit = '', height }: { name?: string; unit?: string; height: number }) {
  return (
    <View style={{ flexDirection: 'row', height: mm(height) }}>
      <View style={[s.cell, { flex: 1, flexDirection: 'row', justifyContent: 'flex-start', alignItems: 'center', paddingLeft: mm(1.2) }]}>
        <View style={s.tick} />
        <Text style={{ marginLeft: mm(1.5), fontSize: name.length > 34 ? 8 : 9.5 }}>{name}</Text>
      </View>
      <View style={[s.cell, { width: mm(13) }]} />
      <View style={[s.cell, { width: mm(13), alignItems: 'center' }]}>
        <Text style={{ fontSize: unit.length > 7 ? 7.5 : 9.5 }}>{unit}</Text>
      </View>
      <AdminTick width={8} />
    </View>
  );
}

/** ครุภัณฑ์ or งานเตรียมการ: the groups to choose from, then two lines to write on */
function WriteInBox({ prefix }: { prefix: string }) {
  const groups = ITEM_GROUPS.filter((g) => g.code.startsWith(`${prefix}-`) && g.name !== UNSORTED_GROUP);
  return (
    <View style={{ flex: 1, borderLeftWidth: 0.7, borderColor: GRID }}>
      <GroupHead code={prefix} name={groups[0]?.category ?? ''} />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: mm(1.5), paddingVertical: 2, borderRightWidth: 0.7, borderBottomWidth: 0.7, borderColor: GRID }}>
        {groups.map((g) => (
          <Text key={g.code} style={{ fontSize: 7.6, marginRight: mm(2.5), lineHeight: 1.35 }}>
            <Text style={s.bold}>{g.code}</Text> {g.name}
          </Text>
        ))}
      </View>
      {[0, 1].map((n) => (
        <View key={n} style={{ flexDirection: 'row', height: mm(6.9) }}>
          <View style={[s.cell, { width: mm(20), flexDirection: 'row', alignItems: 'center' }]}>
            <Text>{`${prefix}-0`}</Text>
            <CodeBox />
          </View>
          <View style={[s.cell, { flex: 1 }]} />
          <View style={[s.cell, { width: mm(13) }]} />
          <View style={[s.cell, { width: mm(13) }]} />
          <AdminTick width={8} />
        </View>
      ))}
    </View>
  );
}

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

export function SiteMaterialFormPdf({ content, companyName }: { content: SiteFormContent; companyName: string }) {
  const logo = companyLogo();
  return (
    <Document title="ใบสั่งวัสดุหน้างาน">
      <Page size="A4" style={s.page} wrap={false}>
        <View style={[s.row, { alignItems: 'center', marginBottom: mm(2) }]}>
          {/* eslint-disable-next-line jsx-a11y/alt-text */}
          {logo && <Image src={logo} style={{ height: mm(15), marginRight: mm(3) }} />}
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 18, fontWeight: 'bold' }}>ใบสั่งวัสดุหน้างาน</Text>
            <Text style={{ fontSize: 9 }}>{companyName}</Text>
          </View>
          <View style={{ width: mm(52) }}>
            <Blank label="เลขที่ใบ" width={52} />
            <Blank label="วันที่" width={52} />
          </View>
        </View>
        {[
          ['โครงการ', 'วันที่ต้องใช้ของ'],
          ['ส่งของที่', 'ผู้รับของ / โทร.'],
        ].map(([a, b]) => (
          <View key={a} style={[s.row, { gap: mm(5) }]}>
            <Blank label={a!} width={108.5} />
            <Blank label={b!} />
          </View>
        ))}
        <View style={[s.section, { marginTop: mm(2.4) }]}>
          <Text style={s.sectionTitle}>1. วัสดุก่อสร้าง</Text>
          <Text style={s.sectionHint}>ดูรหัสกลุ่มจากตารางนี้ แล้วเขียนลงช่อง “รหัสกลุ่ม” หน้ารายการ (ซ้ำบรรทัดบนใส่ ” )</Text>
        </View>
        <GroupKey />
        <FrontTable />
        <View style={[s.row, { gap: mm(4), marginTop: 'auto' }]}>
          <SignBox title="ผู้สั่ง (โฟร์แมน / หน้างาน)" lines={['ลงชื่อ', 'วันที่']} />
          <SignBox title="ผู้ตรวจ" lines={['ลงชื่อ', 'วันที่']} />
          <SignBox title="สำหรับแอดมิน" lines={['เลขที่ PR ในระบบ', 'ผู้คีย์ / วันที่']} tint />
        </View>
      </Page>

      <Page size="A4" style={s.page} wrap={false}>
        <View style={[s.section, { justifyContent: 'space-between' }]}>
          <View style={[s.row, { alignItems: 'flex-end' }]}>
            <Text style={s.sectionTitle}>2. ของใช้หน้างาน (หมวด อื่น)</Text>
            <Text style={s.sectionHint}>ติ๊กของที่ต้องการ เขียนขนาดต่อท้ายชื่อ แล้วใส่จำนวน</Text>
          </View>
          <Blank label="เลขที่ใบ" width={48} />
        </View>
        <View style={[s.row, { gap: mm(3), alignItems: 'flex-start' }]}>
          {layoutSiteForm(content).map((column, c) => (
            <View key={c} style={{ flex: 1, gap: mm(2.2) }}>
              {column.groups.map((g) => (
                <View key={g.code} style={{ borderLeftWidth: 0.7, borderColor: GRID }}>
                  <GroupHead code={g.code} name={groupName(g.code)} />
                  {g.items.map((item, i) => (
                    <ItemRow key={i} name={item.name} unit={item.unit} height={column.rowHeight} />
                  ))}
                  {Array.from({ length: g.blanks }, (_, i) => (
                    <ItemRow key={`blank-${i}`} height={column.rowHeight} />
                  ))}
                </View>
              ))}
            </View>
          ))}
        </View>
        <View style={[s.section, { marginTop: mm(2.4) }]}>
          <Text style={s.sectionTitle}>3. ครุภัณฑ์ และงานเตรียมการ</Text>
          <Text style={s.sectionHint}>เติมเลขกลุ่มตัวท้าย แล้วเขียนรายการ</Text>
        </View>
        <View style={[s.row, { gap: mm(3), alignItems: 'flex-start' }]}>
          <WriteInBox prefix="60" />
          <WriteInBox prefix="80" />
        </View>
      </Page>
    </Document>
  );
}
