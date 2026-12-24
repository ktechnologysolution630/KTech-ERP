import React from 'react';
import { Document, Image, Page, Text, View } from '@react-pdf/renderer';
import { ITEM_GROUPS, UNSORTED_GROUP } from '@/domain/item-groups';
import { groupName, type SiteFormContent } from '@/domain/site-material-form';
import { BRAND } from './form-parts';
import { companyLogo } from './layout';

/** Draft: ลิสต์รายการและรหัสกลุ่ม in letters twice the size, on both sides of one A4 sheet */

const mm = (n: number) => (n * 72) / 25.4;
const SIZE = 18;
const ROW = 7.7;
const CODE = 20;

/** The marks above and below Thai letters take no width */
const fit = (text: string, width: number) => Math.min(SIZE, mm(width) / (text.replace(/\p{Mn}/gu, '').length * 0.47));

function Card({ title, width, children }: { title: string; width: number; children?: React.ReactNode }) {
  return (
    <View style={{ borderWidth: 1, borderColor: BRAND }}>
      <Text style={{ backgroundColor: BRAND, color: '#ffffff', fontSize: fit(title, width - 5), lineHeight: 1.35, fontWeight: 'bold', paddingHorizontal: mm(2) }}>{title}</Text>
      {children && <View style={{ paddingHorizontal: mm(2), paddingVertical: mm(0.8) }}>{children}</View>}
    </View>
  );
}

function Row({ code, name, unit, width }: { code?: string; name: string; unit?: string; width: number }) {
  const room = width - 5 - (code ? CODE : 0);
  const size = fit(unit ? `${name}  ${unit}` : name, room);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', height: mm(ROW) }}>
      {code && <Text style={{ fontSize: SIZE, lineHeight: 1.2, fontWeight: 'bold', width: mm(CODE) }}>{code}</Text>}
      <Text style={{ fontSize: size, lineHeight: 1.2, flex: 1 }}>{name}</Text>
      {unit ? <Text style={{ fontSize: size, lineHeight: 1.2, color: '#475569' }}>{unit}</Text> : null}
    </View>
  );
}

function Category({ prefix, width }: { prefix: string; width: number }) {
  const groups = ITEM_GROUPS.filter((g) => g.code.startsWith(`${prefix}-`) && g.name !== UNSORTED_GROUP);
  return (
    <Card title={`${prefix} ${groups[0]?.category ?? ''}`} width={width}>
      {groups.map((g) => (
        <Row key={g.code} code={g.code} name={g.name} width={width} />
      ))}
    </Card>
  );
}

function Head({ title, sub }: { title: string; sub: string }) {
  const logo = companyLogo();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: mm(2.5) }}>
      {/* eslint-disable-next-line jsx-a11y/alt-text */}
      {logo && <Image src={logo} style={{ height: mm(14), marginRight: mm(3) }} />}
      <View>
        <Text style={{ fontSize: 24, lineHeight: 1.2, fontWeight: 'bold' }}>{title}</Text>
        <Text style={{ fontSize: 12, lineHeight: 1.2 }}>{sub}</Text>
      </View>
    </View>
  );
}

const FULL = 196;
const HALF = 96.5;
const GAP = 3;
const page = { fontFamily: 'Sarabun', color: '#111111', paddingVertical: mm(6), paddingHorizontal: mm(7) };

function Columns<T extends string>({ columns, children }: { columns: T[][]; children: (code: T) => React.ReactNode }) {
  return (
    <View style={{ flexDirection: 'row', gap: mm(GAP), alignItems: 'flex-start' }}>
      {columns.map((codes) => (
        <View key={codes[0]} style={{ flex: 1, gap: mm(2.5) }}>
          {codes.map(children)}
        </View>
      ))}
    </View>
  );
}

export function SiteItemListLargePdf({ content, companyName }: { content: SiteFormContent; companyName: string }) {
  return (
    <Document title="ลิสต์รายการและรหัสกลุ่ม">
      <Page size="A4" style={page}>
        <Head title="ลิสต์รายการและรหัสกลุ่ม" sub={`${companyName} · ใช้คู่กับใบสั่งวัสดุหน้างาน`} />
        <View style={{ gap: mm(2.5) }}>
          <Columns columns={[['10', '20', '30'], ['40', '50', '60']]}>{(p) => <Category key={p} prefix={p} width={HALF} />}</Columns>
          <Category prefix="80" width={FULL} />
        </View>
      </Page>
      <Page size="A4" style={page}>
        <Head title="90 ของใช้หน้างาน (หมวด อื่น)" sub={`${companyName} · ใช้คู่กับใบสั่งวัสดุหน้างาน`} />
        <Columns columns={[['90-07', '90-01', '90-05', '90-06'], ['90-02', '90-04', '90-03', '90-08']]}>
          {(code) => {
            const items = content[code] ?? [];
            return (
              <Card key={code} title={`${code} ${groupName(code).replace('ส่วนบุคคล', '')}`} width={HALF}>
                {items.length > 0 && items.map((item, i) => <Row key={i} name={item.name} unit={item.unit} width={HALF} />)}
              </Card>
            );
          }}
        </Columns>
      </Page>
    </Document>
  );
}
