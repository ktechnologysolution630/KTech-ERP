import { ITEM_GROUPS, classifyItem, groupOfItemCode } from './item-groups';
import { type StockCategory } from './stock';
import { normalizeSearch } from '@/lib/search-match';

/**
 * Words that tell which item group a typed name belongs to. The longest word found wins, so
 * "ท่อร้อยสาย" (electrical) beats "ท่อ" and "เหล็กกล่อง" (steel sections) beats "เหล็ก".
 */
const GROUP_KEYWORDS: Record<string, string[]> = {
  '10-01': ['ปูนซีเมนต์', 'ปูนซิเมนต์', 'ซีเมนต์', 'ปูนถุง', 'คอนกรีต', 'ปูนผสมเสร็จ', 'ปูนโครงสร้าง', 'ปูนเสือ', 'ปูนช้าง', 'ปูนอินทรี', 'ปูนทีพีไอ', 'tpi', 'ready mix', 'readymix', 'ปูนมาร์ค', 'ปูนปอร์ตแลนด์'],
  '10-02': ['เหล็กเส้น', 'เหล็กข้ออ้อย', 'เหล็กกลม', 'เหล็กเสริม', 'db10', 'db12', 'db16', 'db20', 'db25', 'rb6', 'rb9', 'ลวดผูกเหล็ก', 'ตะแกรงเหล็ก', 'wire mesh', 'ไวร์เมช', 'ลวดอัดแรง', 'pc wire'],
  '10-03': ['เหล็กรูปพรรณ', 'เหล็กกล่อง', 'เหล็กแป๊บ', 'เหล็กฉาก', 'เหล็กรางน้ำ', 'เหล็กตัวซี', 'เหล็กไอบีม', 'ไอบีม', 'h-beam', 'h beam', 'เอชบีม', 'ไวด์แฟลงก์', 'wide flange', 'เหล็กแผ่น', 'เพลทเหล็ก', 'ท่อเหล็ก', 'เหล็กแบน', 'c-channel'],
  '10-04': ['ไม้แบบ', 'ไม้อัด', 'ไม้ค้ำยัน', 'ค้ำยัน', 'นั่งร้าน', 'ไม้ยาง', 'ไม้เบญจพรรณ', 'ไม้ไผ่', 'แบบเหล็ก', 'ไม้ฟิล์ม', 'แจ็คนั่งร้าน', 'ตะปู'],
  '10-05': ['เสาเข็ม', 'เข็มเจาะ', 'เข็มตอก', 'เข็มไมโคร', 'สปันไมโครไพล์', 'ไมโครไพล์', 'เข็มหกเหลี่ยม', 'เข็มไอ'],
  '10-06': ['ทรายหยาบ', 'ทรายละเอียด', 'ทรายถม', 'ทราย', 'หินคลุก', 'หินเกล็ด', 'หิน 1', 'หิน 2', 'หินใหญ่', 'ดินถม', 'ลูกรัง', 'ดินลูกรัง', 'กรวด'],
  '10-07': ['น้ำยากันซึม', 'น้ำยาผสมคอนกรีต', 'สารผสมเพิ่ม', 'สารกันซึม', 'น้ำยาบ่มคอนกรีต', 'น้ำยาทาแบบ', 'กันซึม', 'non-shrink', 'นอนชริ้งค์', 'อีพ็อกซี่เกราท์', 'grout'],
  '10-08': ['พุก', 'สลักเกลียว', 'น็อต', 'แหวนรอง', 'ลวดสลิง', 'แผ่นยางรองคาน', 'ลวดเชื่อม', 'ธูปเชื่อม', 'เคมีเสียบเหล็ก'],
  '20-01': ['อิฐมอญ', 'อิฐบล็อก', 'อิฐมวลเบา', 'บล็อกแก้ว', 'อิฐ', 'คอนกรีตบล็อก', 'ปูนก่อ', 'q-con', 'คิวคอน', 'ซุปเปอร์บล็อก', 'เสาเอ็น', 'ทับหลัง'],
  '20-02': ['ปูนฉาบ', 'ปูนฉาบผิว', 'ปูนสกิมโค้ท', 'สกิมโค้ท', 'skim coat', 'ปูนเทปรับระดับ', 'ตาข่ายกันร้าว', 'เซียมกันร้าว', 'ปูนกาวติดกระเบื้อง', 'ปูนฉาบอิฐมวลเบา'],
  '20-03': ['กระเบื้องปูพื้น', 'กระเบื้องพื้น', 'กระเบื้องแกรนิตโต้', 'แกรนิตโต้', 'แกรนิต', 'หินอ่อน', 'ไม้ปาร์เก้', 'พื้นลามิเนต', 'ลามิเนต', 'กระเบื้องยาง', 'spc', 'ยาแนว', 'กระเบื้องผนัง', 'กระเบื้องเซรามิค', 'เซรามิค'],
  '20-04': ['ฝ้า', 'ยิปซัม', 'ยิปซั่ม', 'ฝ้าทีบาร์', 'ทีบาร์', 'โครงคร่าวฝ้า', 'ไม้ฝาเฌอร่า', 'ฝ้าเพดาน', 'ฉาบรอยต่อ', 'วีว่าบอร์ด', 'สมาร์ทบอร์ด'],
  '20-05': ['สังกะสี', 'กระเบื้องหลังคา', 'หลังคา', 'เมทัลชีท', 'metal sheet', 'เมทัลชีต', 'ลอนคู่', 'ซีแพค', 'cpac', 'โครงหลังคา', 'จันทัน', 'แปหลังคา', 'ครอบสันหลังคา', 'ครอบหลังคา', 'รางน้ำฝน', 'แผ่นสะท้อนความร้อน', 'ฉนวนหลังคา', 'แฟลชชิ่ง', 'ไม้เชิงชาย', 'เชิงชาย', 'โพลีคาร์บอเนต', 'แผ่นใส'],
  '20-06': ['ประตู', 'หน้าต่าง', 'วงกบ', 'บานพับ', 'ลูกบิด', 'มือจับประตู', 'กุญแจ', 'กระจก', 'อลูมิเนียม', 'บานเลื่อน', 'บานกระทุ้ง', 'โช๊คอัพประตู', 'มุ้งลวด', 'เหล็กดัด', 'ประตูม้วน'],
  '20-07': ['สีทา', 'สีน้ำ', 'สีน้ำมัน', 'สีรองพื้น', 'รองพื้น', 'สีกันสนิม', 'กันสนิม', 'ทินเนอร์', 'แลคเกอร์', 'วานิช', 'ยูรีเทน', 'สีพ่น', 'สีอีพ็อกซี่', 'สีโจตัน', 'สีทีโอเอ', 'toa', 'จระเข้', 'ลูกกลิ้งทาสี', 'แปรงทาสี', 'โป๊วสี', 'สี'],
  '20-08': ['บัวพื้น', 'บัวเชิงผนัง', 'ราวบันได', 'ราวกันตก', 'วอลเปเปอร์', 'ผ้าม่าน', 'มู่ลี่', 'ซิลิโคน', 'ป้ายชื่อ', 'ตู้บิวท์อิน', 'บิวท์อิน', 'เคาน์เตอร์'],
  '30-01': ['ท่อพีวีซี', 'ท่อ pvc', 'pvc', 'พีวีซี', 'ท่อ ppr', 'ppr', 'ท่อพีอี', 'ท่อ pe', 'hdpe', 'ข้อต่อ', 'ข้องอ', 'สามทาง', 'ข้อลด', 'ท่อน้ำดี', 'ท่อประปา', 'กาวทาท่อ', 'ท่อน้ำไทย', 'ท่อตราช้าง', 'ท่อเหล็กอาบสังกะสี', 'ท่อ gi'],
  '30-02': ['ท่อน้ำทิ้ง', 'ท่อระบายน้ำ', 'ท่อคอนกรีต', 'บ่อพัก', 'ตะแกรงระบายน้ำ', 'ฟลอร์เดรน', 'floor drain', 'รางระบายน้ำ', 'ท่อส้วม', 'ท่อโสโครก', 'ดักกลิ่น'],
  '30-03': ['สุขภัณฑ์', 'ชักโครก', 'โถส้วม', 'โถปัสสาวะ', 'อ่างล้างหน้า', 'อ่างล้างมือ', 'อ่างอาบน้ำ', 'โถสุขภัณฑ์', 'american standard', 'cotto', 'คอตโต้'],
  '30-04': ['ก๊อกน้ำ', 'ก๊อก', 'วาล์ว', 'บอลวาล์ว', 'ฝักบัว', 'สายฉีดชำระ', 'สต็อปวาล์ว', 'มิเตอร์น้ำ', 'ประตูน้ำ', 'เช็ควาล์ว', 'ลูกลอย'],
  '30-05': ['ปั๊มน้ำ', 'ถังเก็บน้ำ', 'แทงค์น้ำ', 'ถังน้ำ', 'ถังพีอี', 'ถังสแตนเลส', 'ปั๊มอัตโนมัติ', 'ปั๊มแช่', 'ไดโว่'],
  '30-06': ['ถังบำบัด', 'บ่อบำบัด', 'ถังบำบัดน้ำเสีย', 'ถังดักไขมัน', 'บ่อเกรอะ', 'บ่อซึม', 'ถังส้วม'],
  '40-01': ['สายไฟ', 'สาย thw', 'thw', 'สาย vaf', 'vaf', 'สาย nyy', 'nyy', 'สาย vct', 'vct', 'สายเมน', 'สายดิน', 'สายทองแดง', 'yazaki', 'ยาซากิ', 'phelps dodge', 'เฟลปส์ดอด์จ'],
  '40-02': ['ท่อร้อยสาย', 'ท่อ emt', 'emt', 'ท่อ imc', 'imc', 'ท่อ rsc', 'ท่ออ่อน', 'ท่อเฟล็กซ์', 'flex', 'รางวายเวย์', 'wireway', 'รางสายไฟ', 'รางเคเบิล', 'cable tray', 'เคเบิ้ลเทรย์', 'ท่อเหลือง', 'ท่อร้อยสายไฟ', 'บ๊อกซ์', 'บล็อกลอย', 'กล่องพักสาย'],
  '40-03': ['ตู้ไฟ', 'ตู้ควบคุม', 'ตู้ mdb', 'mdb', 'ตู้ db', 'ตู้โหลดเซ็นเตอร์', 'โหลดเซ็นเตอร์', 'คอนซูมเมอร์', 'consumer unit', 'เบรกเกอร์', 'เบรคเกอร์', 'breaker', 'mcb', 'mccb', 'rcbo', 'กันดูด', 'เซฟทีคัท', 'แมกเนติก', 'คัทเอาท์', 'ฟิวส์'],
  '40-04': ['สวิตช์', 'สวิทช์', 'สวิตซ์', 'เต้ารับ', 'ปลั๊ก', 'ปลั๊กไฟ', 'หน้ากากสวิตช์', 'ฝาครอบสวิตช์', 'panasonic wide', 'ปลั๊กพ่วง'],
  '40-05': ['หลอดไฟ', 'หลอด led', 'led', 'ดาวน์ไลท์', 'downlight', 'โคมไฟ', 'ดวงโคม', 'ฟลูออเรสเซนต์', 'สปอตไลท์', 'ไฟฉุกเฉิน', 'ไฟถนน', 'แผงไฟ', 'ไฟเส้น', 'ไฟสนาม', 'ไฟ exit'],
  '40-06': ['สายแลน', 'สาย lan', 'lan', 'cat6', 'cat5', 'ไฟเบอร์', 'fiber', 'สายโทรศัพท์', 'เต้ารับแลน', 'ตู้แร็ค', 'rack', 'switch hub', 'ไวไฟ', 'wifi', 'access point', 'เราเตอร์', 'router', 'สายทีวี', 'rg6'],
  '40-07': ['กล้องวงจรปิด', 'cctv', 'กล้อง ip', 'ตัวตรวจจับควัน', 'smoke detector', 'ดีเทคเตอร์', 'fire alarm', 'สัญญาณเตือนไฟไหม้', 'แจ้งเหตุเพลิงไหม้', 'คีย์การ์ด', 'access control', 'สแกนนิ้ว', 'ไซเรน', 'nvr', 'dvr'],
  '40-08': ['หม้อแปลง', 'เครื่องกำเนิดไฟฟ้า', 'เจนเนอเรเตอร์', 'generator', 'โซลาร์เซลล์', 'โซล่าเซลล์', 'solar', 'แผงโซลาร์', 'อินเวอร์เตอร์', 'inverter', 'ups', 'คาปาซิเตอร์', 'มิเตอร์ไฟ', 'ล่อฟ้า', 'หลักดิน', 'กราวด์ร็อด'],
  '50-01': ['แอร์', 'เครื่องปรับอากาศ', 'คอยล์เย็น', 'คอยล์ร้อน', 'fcu', 'ahu', 'chiller', 'ชิลเลอร์', 'vrf', 'vrv', 'แอร์ติดผนัง', 'แอร์สี่ทิศทาง', 'daikin', 'ไดกิ้น', 'mitsubishi', 'มิตซู', 'carrier', 'แคเรียร์'],
  '50-02': ['ท่อน้ำยา', 'ท่อทองแดง', 'ท่อน้ำทิ้งแอร์', 'ท่อแอร์', 'แฟลร์นัท', 'ท่อสารทำความเย็น'],
  '50-03': ['ฉนวนหุ้มท่อ', 'ยางหุ้มท่อ', 'อาร์มาเฟล็กซ์', 'armaflex', 'แอโรเฟล็กซ์', 'aeroflex', 'ฉนวนยาง', 'ใยแก้วหุ้มท่อ', 'เทปพันท่อ'],
  '50-04': ['ท่อลม', 'ท่อดักท์', 'ดักท์', 'duct', 'หัวจ่ายลม', 'diffuser', 'ดิฟฟิวเซอร์', 'หน้ากากลมกลับ', 'grille', 'ท่อลมอ่อน', 'flexible duct', 'แดมเปอร์', 'damper'],
  '50-05': ['พัดลมระบายอากาศ', 'พัดลมดูดอากาศ', 'exhaust fan', 'ventilation', 'พัดลมเพดาน', 'พัดลมโคจร', 'พัดลมอุตสาหกรรม', 'ระบายอากาศ', 'ลูกหมุนระบายอากาศ'],
  '50-06': ['น้ำยาแอร์', 'น้ำยาทำความเย็น', 'r32', 'r410', 'r22', 'ขาแขวนแอร์', 'ขายางรองคอยล์', 'รางครอบท่อแอร์', 'เบรคเก็ตแอร์', 'สารทำความเย็น'],
  '60-01': ['โต๊ะ', 'เก้าอี้', 'ตู้เอกสาร', 'ตู้เก็บเอกสาร', 'ชั้นวาง', 'โซฟา', 'ตู้ล็อกเกอร์', 'ล็อกเกอร์', 'เฟอร์นิเจอร์', 'โต๊ะประชุม'],
  '60-02': ['คอมพิวเตอร์', 'โน้ตบุ๊ก', 'โน๊ตบุ๊ค', 'notebook', 'laptop', 'จอคอม', 'มอนิเตอร์', 'monitor', 'เครื่องพิมพ์', 'ปริ้นเตอร์', 'printer', 'สแกนเนอร์', 'แท็บเล็ต', 'ipad', 'เมาส์', 'คีย์บอร์ด', 'ฮาร์ดดิสก์', 'ups คอม'],
  '60-03': ['โปรเจคเตอร์', 'projector', 'จอรับภาพ', 'ทีวี', 'กล้องถ่ายรูป', 'ลำโพง', 'ไมโครโฟน', 'เครื่องขยายเสียง', 'ป้ายโฆษณา', 'ไวนิล'],
  '60-04': ['ตู้เย็น', 'ไมโครเวฟ', 'กาต้มน้ำ', 'เครื่องทำน้ำเย็น', 'ตู้กดน้ำ', 'หม้อหุงข้าว', 'เตาแก๊ส', 'เครื่องซักผ้า', 'พัดลมตั้งพื้น'],
  '60-05': ['สว่าน', 'เลื่อย', 'เครื่องเจียร', 'หินเจียร', 'เครื่องตัด', 'เครื่องเชื่อม', 'ตู้เชื่อม', 'เครื่องผสมคอนกรีต', 'โม่ผสมปูน', 'เครื่องตบดิน', 'เครื่องจี้คอนกรีต', 'ปั๊มลม', 'กล้องระดับ', 'บันไดอลูมิเนียม', 'บล็อกไฟฟ้า', 'makita', 'มากีต้า', 'bosch', 'บ๊อช'],
  '60-06': ['รถกระบะ', 'รถบรรทุก', 'รถยนต์', 'รถเครน', 'รถแบคโฮ', 'แบคโฮ', 'รถตัก', 'รถยก', 'โฟล์คลิฟท์', 'forklift', 'รถจักรยานยนต์', 'มอเตอร์ไซค์', 'ยางรถ'],
  '60-07': ['ถังดับเพลิง', 'เครื่องดับเพลิง', 'สายฉีดน้ำดับเพลิง', 'ตู้ดับเพลิง', 'ไฟส่องฉุกเฉิน', 'ป้ายทางหนีไฟ', 'อุปกรณ์ปฐมพยาบาล', 'กล่องปฐมพยาบาล'],
  '80-01': ['แคมป์คนงาน', 'ที่พักคนงาน', 'บ้านพักคนงาน', 'ห้องน้ำชั่วคราว', 'ห้องน้ำคนงาน', 'สุขาเคลื่อนที่', 'ส้วมชั่วคราว'],
  '80-02': ['สำนักงานสนาม', 'ไซต์ออฟฟิศ', 'site office', 'ตู้คอนเทนเนอร์', 'คอนเทนเนอร์', 'โรงเก็บวัสดุ', 'โกดังชั่วคราว', 'ห้องเก็บของชั่วคราว'],
  '80-03': ['ไฟชั่วคราว', 'ประปาชั่วคราว', 'ขอมิเตอร์ชั่วคราว', 'มิเตอร์ชั่วคราว', 'น้ำประปาชั่วคราว', 'เสาไฟชั่วคราว'],
  '80-04': ['รั้วชั่วคราว', 'รั้วสังกะสีชั่วคราว', 'รั้วเมทัลชีทชั่วคราว', 'ทางเข้าออกชั่วคราว', 'ประตูรั้วชั่วคราว', 'แผงกั้น', 'แบริเออร์', 'barrier'],
  '90-01': ['หมวกนิรภัย', 'หมวกเซฟตี้', 'รองเท้าเซฟตี้', 'รองเท้าบูท', 'ถุงมือ', 'แว่นตานิรภัย', 'หน้ากากกันฝุ่น', 'หน้ากาก n95', 'เข็มขัดนิรภัย', 'ฮาร์เนส', 'harness', 'เสื้อสะท้อนแสง', 'ที่อุดหู', 'ppe', 'เซฟตี้'],
  '90-02': ['ใบตัด', 'ใบเจียร', 'เทปกาว', 'เทปพันสายไฟ', 'กระดาษทราย', 'แปรงลวด', 'ถุงขยะ', 'เชือก', 'ผ้าใบ', 'พลาสติกคลุม', 'ผ้ายาง', 'น้ำมันโซล่า', 'น้ำมันเครื่อง', 'แก๊สหุงต้ม', 'เข็มขัดรัดสาย', 'เคเบิ้ลไทร์', 'cable tie'],
  '90-03': ['ป้ายโครงการ', 'ป้ายเตือน', 'ป้ายความปลอดภัย', 'ป้ายชั่วคราว', 'ป้ายจราจร', 'เทปกั้นเขต', 'ไฟกระพริบ'],
  '90-04': ['กระดาษ a4', 'กระดาษ', 'ปากกา', 'ดินสอ', 'แฟ้ม', 'หมึกพิมพ์', 'ตลับหมึก', 'โทนเนอร์', 'toner', 'ลวดเย็บ', 'แม็ก', 'เครื่องเขียน', 'สมุด', 'ซองจดหมาย'],
  '90-05': ['หญ้า', 'ต้นไม้', 'ดินปลูก', 'ปุ๋ย', 'กระถาง', 'สนามหญ้า', 'หญ้าเทียม', 'ไม้ประดับ', 'หินประดับ', 'แผ่นทางเดิน', 'สปริงเกอร์'],
  '90-07': ['อุปกรณ์ช่าง', 'เครื่องมือช่าง', 'รถเข็นปูน', 'รถเข็น', 'ดอกสว่าน', 'ดอกไขควง', 'ฟองน้ำฉาบปูน', 'ฟองน้ำ', 'กรวยจราจร', 'กรวยยาง', 'เกรียง', 'เกรียงฉาบ', 'กะบะปูน', 'ถังปูน', 'บุ้งกี๋', 'จอบ', 'เสียม', 'พลั่ว', 'ประแจ', 'ไขควง', 'ค้อน', 'ตลับเมตร', 'ระดับน้ำ', 'สายยางระดับ', 'ลูกดิ่ง', 'เอ็นตีแนว', 'บักเต้า', 'ปืนยิงซิลิโคน', 'คีม', 'คัตเตอร์', 'ใบเลื่อย', 'ฉากช่าง'],
  '90-06': ['ค่าขนส่ง', 'ค่าบริการ', 'ค่าเช่า', 'ค่าจ้าง', 'ค่าธรรมเนียม', 'ค่าตรวจสอบ', 'ค่าทดสอบ', 'ทดสอบคอนกรีต', 'ค่าติดตั้ง', 'ค่าเดินทาง'],
};

/** Keyword list flattened and sorted longest first, so the most specific word is tried first */
const KEYWORDS: { word: string; groupCode: string }[] = Object.entries(GROUP_KEYWORDS)
  .flatMap(([groupCode, words]) => words.map((w) => ({ word: normalizeSearch(w), groupCode })))
  .sort((a, b) => b.word.length - a.word.length);

export interface DetectedItemType {
  category: StockCategory;
  /** Group name under the category ('' when only the category is known) */
  group: string;
  /** How it was found: an item already in the register, or a word in the name */
  source: 'register' | 'keyword';
  /** The register item or word that decided it */
  matched: string;
}

/** Item as the register holds it */
export interface RegisterItem {
  code: string;
  name: string;
  category?: string | null;
}

/** Latin words need a boundary so "lan" does not fire inside "plan"; Thai has no spaces between words */
function containsWord(hay: string, word: string): boolean {
  // A very short Thai word ("สี") only counts at the start of a word, not inside "เสียง"
  if (!/^[a-z0-9]/.test(word)) return word.length > 2 ? hay.includes(word) : hay.startsWith(word) || hay.includes(` ${word}`);
  const at = hay.indexOf(word);
  if (at < 0) return false;
  let i = at;
  while (i >= 0) {
    const before = i === 0 ? '' : hay[i - 1];
    const after = hay[i + word.length] ?? '';
    if (!/[a-z0-9]/.test(before) && !/[a-z]/.test(after)) return true;
    i = hay.indexOf(word, i + 1);
  }
  return false;
}

/** Category and group of a typed name from its words alone */
export function detectByKeyword(text: string): DetectedItemType | null {
  const hay = normalizeSearch(text);
  if (hay.length < 2) return null;
  for (const k of KEYWORDS) {
    if (!containsWord(hay, k.word)) continue;
    const g = ITEM_GROUPS.find((x) => x.code === k.groupCode);
    if (g) return { category: g.category, group: g.name, source: 'keyword', matched: k.word };
  }
  return null;
}

/** Group of an item nobody has sorted yet (90-08 อื่นๆ), or a line of หมวด อื่น with no group at all */
export const UNSORTED_CATEGORY = 'อื่น';
export const UNSORTED_GROUP = 'อื่นๆ';
export const isUnsortedPlace = (category: string | null | undefined, group: string | null | undefined) =>
  category === UNSORTED_CATEGORY && (!group || group === UNSORTED_GROUP);

/**
 * Group to file a new item in without anyone checking it; null when a person should decide.
 * Stricter than detectItemType: a Thai name leads with what the thing is, so only the words the
 * name starts with count ("ดอกสว่านเจาะคอนกรีต" is a drill bit, "น้ำยาล้างแอร์" is not an air
 * conditioner), or a register item whose whole name the new one starts with. When those two
 * point at different groups nothing is guessed.
 */
export function confidentGroup(name: string, register: readonly RegisterItem[] = []): (typeof ITEM_GROUPS)[number] | null {
  const q = normalizeSearch(name);
  const starts = (word: string) =>
    word.length >= 3 && q.startsWith(word) && !(/[a-z0-9]$/.test(word) && /^[a-z0-9]/.test(q.slice(word.length)));
  const word = KEYWORDS.find((k) => starts(k.word));

  let bestLength = 0;
  const near = new Set<string>();
  for (const item of register) {
    const n = normalizeSearch(item.name);
    if (n.length < 4 || n.length < bestLength || !starts(n)) continue;
    const g = groupOfItemCode(item.code);
    if (!g || isUnsortedPlace(g.category, g.name)) continue;
    if (n.length > bestLength) near.clear();
    bestLength = n.length;
    near.add(g.code);
  }
  const codes = new Set([...near, ...(word ? [word.groupCode] : [])]);
  if (codes.size !== 1) return null;
  const [code] = codes;
  return ITEM_GROUPS.find((g) => g.code === code) ?? null;
}

/**
 * Category and group for what someone types as an item name. The register comes first: an item
 * of the same name, else one whose name contains the text (or the other way round), says where
 * it belongs. Otherwise words in the name decide (สังกะสี → งานสถาปัตยกรรม › งานหลังคา).
 * Null when nothing points anywhere.
 */
export function detectItemType(text: string, register: readonly RegisterItem[] = []): DetectedItemType | null {
  const q = normalizeSearch(text);
  if (q.length < 2) return null;
  const byWord = detectByKeyword(q);

  const placed = (item: RegisterItem) => {
    const c = classifyItem(item);
    return c.category ? { category: c.category, group: c.group, item } : null;
  };
  const exact = register.find((i) => normalizeSearch(i.name) === q || normalizeSearch(i.code) === q);
  const near =
    exact ??
    (q.length >= 3
      ? register.find((i) => {
          const n = normalizeSearch(i.name);
          return n.length >= 3 && (n.includes(q) || q.includes(n)) && placed(i);
        })
      : undefined);
  const fromRegister = near ? placed(near) : null;

  if (fromRegister) {
    // The register knows the category; a keyword under the same category fills a missing group
    const group = fromRegister.group || (byWord && byWord.category === fromRegister.category ? byWord.group : '');
    return { category: fromRegister.category, group, source: 'register', matched: near!.name };
  }
  return byWord;
}
