# คู่มือใช้งาน FlowDoc Service 0.6.5

Service `0.6.5` ใช้ Core `0.6.2` จาก `20fd3b9` สำหรับช่องวันที่ ตารางในคอลัมน์เนื้อหา และการจัดหน้าตารางเป็นช่วง
ให้ build กับ Frontend ที่สร้าง Browser Worker จาก Core commit เดียวกัน
เมื่อเปิด `FLOWDOC_PERSONAL_BODY_COLUMNS=1` ในพื้นที่ส่วนตัว ให้ตรวจว่า
การอ่านคลังฟอนต์และร่างส่ง `X-FlowDoc-Column-Tables: 1` เมื่อ Worker และ Service
ใช้ Core ตรงกัน ตัวจัดหน้าพร้อมทำงาน และแพ็กเกจระบุ `bodyColumnTables`
ก่อนเปลี่ยนชุดให้สำรองฐานข้อมูล ตรวจการอัปเกรดถึง 065 บนสำเนา แล้วลองบันทึกและเปิดร่างซ้ำ
การกลับไปใช้รุ่นเก่าต้องใช้ฐานข้อมูลที่มีประวัติการอัปเกรดตรงกับรุ่นนั้น และเก็บงานที่แก้หลังสลับไว้ก่อน

The first Service v0.6.0 snapshot (352260c, Core 0.5.6 at db89351) is preserved at `archive/service-v0.6.0-first`. Check `vendor/manifest.json` at that archived ref when rebuilding an existing installation.

## Authority Boundary

Owner: flowdoc-service. Scope: repository-owned runtime setup, API usage and
experimental resource-profile configuration. This guide does not promote a
release, installation, shared FlowDoc readiness or cross-repository status;
Project Control governs those claims.

## ชุดส่งมอบ Service 0.6.5

ชุดพัฒนานี้ใช้ Core `20fd3b9` ตามไฟล์และ SHA-256 ใน `vendor/manifest.json`
ก่อนเปลี่ยนอิมเมจ ให้หยุดรับงานใหม่และให้อิมเมจเดิมทำงานในคิวให้จบ รวมถึงงานตรวจฟอนต์ที่ยังค้าง
งานเดิมเก็บ checksum ของ Core ตอนรับงานไว้ แม้เลขรุ่น Core ตรงกัน การสลับไปใช้ไฟล์คนละชุดอาจทำให้งานเดิมจบด้วย `RENDERER_PIN_MISMATCH`
สำรองฐานข้อมูล ไฟล์ และการตั้งค่าไว้ด้วยกัน เมื่อติดตั้งให้ตรวจ checksum กับอิมเมจที่ใช้จริงแล้วลอง Preview และออก PDF จากโครงเดียวกัน
สำหรับ Editor บริษัทในชุดทดลอง ให้ build อิมเมจ Preview จาก Service และไฟล์ Editor ชุดเดียวกับที่จะเปิด โดยรันจากโฟลเดอร์ Service หลัง build ทั้งสองส่วนแล้ว

```powershell
node trials/permission/preview-build.mjs ../flowdoc-fontend flowdoc-service:0.6.5 flowdoc-company-preview:service-0.6.5
$env:FLOWDOC_COMPANY_PREVIEW_IMAGE = 'flowdoc-company-preview:service-0.6.5'
```

เริ่ม Service ชุดทดลองด้วยค่านี้ ตัวระบบตรวจ SHA-256 ของ Core ในอิมเมจ Preview ก่อนเปิดให้แสดงกระดาษหรือส่งออก PDF
Workspace รุ่นนี้ใช้ migration ถึง 065 ก่อนเริ่มแอป ใช้ Service และ Core ที่ตรึง checksum ไว้เป็นคู่ตาม manifest

### สร้างอิมเมจเว็บ Workspace พร้อม Preview

ใช้ checkout ของ Frontend และ Service ที่ต้องการใช้งานคู่กัน ติดตั้ง dependency และ build Frontend ด้วย `npm ci` กับ `npm run build` จากนั้นรันคำสั่งต่อไปนี้ใน checkout ของ Service

```powershell
docker build --target runtime -t flowdoc-service:workspace-base .
node trials/permission/preview-build.mjs ../flowdoc-fontend flowdoc-service:workspace-base flowdoc-service:workspace workspace
```

อิมเมจ `flowdoc-service:workspace` รวมหน้าเข้าสู่ระบบ คลังบัญชี Editor ตัวจัดหน้า Preview และชุดส่งออก PDF/Word จาก checkout ที่ใช้ build ตรวจ pin ของ Core ระหว่างประกอบอิมเมจ ทางรันเดิมที่ใช้ตัวจัดหน้าเป็นอิมเมจแยกยังใช้เป้าหมาย `worker` ได้

ก่อนเริ่ม Service ให้ใช้ CLI จากอิมเมจเดียวกันรัน `migrate` กับฐาน Workspace ที่จะใช้ ชุดนี้มี migration ถึง 065 บัญชีและข้อมูลเดิมต้องมาจากการกู้ฐานที่ตรงกัน ใช้ `DATABASE_URL` จากไฟล์ค่าตั้งเครื่องและระบุ `FLOWDOC_WORKSPACE_ORIGIN` เป็น URL ที่เบราว์เซอร์ใช้จริง ตัวอย่างรันพอร์ตทดลองบนเครื่องโดยใช้เครือข่ายที่เข้าถึงฐานได้

```powershell
docker run --rm --network $workspaceNetwork --env-file $workspaceEnv --entrypoint node flowdoc-service:workspace /app/dist/cli.js migrate
docker run --init --network $workspaceNetwork --env-file $workspaceEnv -p 127.0.0.1:5421:5421 -e HOST=0.0.0.0 -e PORT=5421 -e FLOWDOC_WORKSPACE_ORIGIN=http://127.0.0.1:5421 flowdoc-service:workspace
```

ถ้าเปิด Workspace ผ่าน HTTPS หลายชุดบน hostname เดียวกัน ให้ตั้ง `FLOWDOC_WORKSPACE_SESSION_COOKIE_SUFFIX` เป็นค่าต่างกัน ใช้อักษรอังกฤษตัวเล็กหรือตัวเลข 1–32 ตัว ค่า `5000` จะใช้ชื่อคุกกี้ `__Host-flowdoc-workspace-5000` และตั้งชื่อคุกกี้ของหน้า Guide ตามกัน เมื่อเว้นค่าจะใช้ชื่อคุกกี้เดิม

เมื่อนำฐานเดิมมาใช้ ให้ผูกที่เก็บฟอนต์ที่ตรงกับฐานผ่าน `FONT_STORAGE_DIR` และที่เก็บภาพพื้นหลังกระดาษเดิมผ่าน `FLOWDOC_SECTION_BACKGROUND_DIR` ที่เก็บภาพใช้โฟลเดอร์ตาม UUID ของโครง ภายในเก็บ `sections.json` และไฟล์ภาพชื่อ SHA-256 ตามนามสกุลเดิม ข้อมูลทั้งสองส่วนต้องย้ายพร้อมสำเนาฐานและไฟล์ของระบบ

ส่ง `Document-Version` เป็นเลขเวอร์ชันในคำขอสร้างเอกสารแบบ multipart
เพื่อเลือกเวอร์ชันที่เผยแพร่แล้ว หากไม่ส่ง Service ใช้รุ่นที่ตั้งไว้สำหรับแม่แบบและผู้เรียกตาม ownerKey กับ principalId หากยังไม่ได้ตั้งจะใช้รุ่นเผยแพร่ล่าสุด
การอ่านสถานะงานด้วย JSON ใช้ task ID ตามเดิม

Migration 032–051 เปลี่ยนชื่อคอลัมน์ PostgreSQL โดยใช้คำนำหน้าของตาราง
ฟิลด์ในคำขอเอกสาร ผลตอบกลับ และโครงเอกสารที่ส่งให้ Core ใช้ชื่อเดิม
ตอนรัน migration 033 เทมเพลตและไฟล์อัปโหลดเก่าที่ระบุเจ้าของได้จะใช้ Workspace เดิม
รายการที่ยังไม่มีเจ้าของจะเข้า Workspace บริษัท A หากมีข้อมูลระบุเจ้าของแต่หา Workspace ไม่พบ
คำสั่งจะหยุดและย้อนการเปลี่ยนแปลงทั้งหมด รายการใหม่ไม่มีค่าเริ่มต้นเป็น A

ใช้ CLI จากอิมเมจ Service รุ่นเดียวกับที่จะเปิดใช้งาน และซ้อมกับฐานและพื้นที่เก็บไฟล์ที่กู้คืนจากสำเนาสำรอง
เมื่ออัปเกรดแล้วให้รัน migration ซ้ำและตรวจว่าไม่มีไฟล์ใหม่ให้ใช้ จากนั้นทดสอบส่งออก PDF และ DOCX
รวมถึงสิทธิ์ของ Workspace หากต้องย้อนกลับ ให้กู้ฐาน ไฟล์ การตั้งค่า และอิมเมจจากจุดสำรองเดียวกัน

## อัปเกรดเป็น migration 057

Service `0.6.2` เพิ่มตารางเก็บผังต้นฉบับของโครงร่างที่นำเข้าจาก PDF ใน migration 056 ชุดวันที่เพิ่มชนิดตัวแปร `date` ใน migration 057 ขั้นตอนนี้อ้างถึงอิมเมจชุดวันที่ที่ตรึงไว้ สำหรับสาขาพัฒนาปัจจุบันให้ดู [อัปเกรดเป็น migration 065](#อัปเกรดเป็น-migration-065)

1. ตรวจเลข migration ล่าสุดและ SHA-256 ของ Core จากอิมเมจที่รันอยู่ ระงับการรับงานใหม่ก่อนสลับรุ่น แล้วรอให้งานที่ต้องเก็บผลออกจากคิวด้วยอิมเมจเดิม ตรวจคำขอตรวจฟอนต์ที่ยังเปิดอยู่ด้วย
2. สำรอง PostgreSQL, พื้นที่เก็บเอกสารและอัปโหลด, ฟอนต์, ภาพพื้นหลัง, การตั้งค่า และอิมเมจรุ่นเดิมจากจุดเวลาเดียวกัน กู้เป็นชุดทดสอบแยกก่อน
3. รัน `migrate` จากอิมเมจ Service ชุดพัฒนากับฐานที่กู้ไว้ ตรวจว่าได้ถึง 057 และรันซ้ำแล้วไม่มี migration เพิ่ม ตรวจเจ้าของโครงและไฟล์ก่อนกับหลัง สำหรับฐานที่ยังอยู่ที่ 031 ให้ตรวจรายการเดิมที่ไม่มีเจ้าของเข้า A ตาม migration 033
4. เปิด Workspace บนชุดทดสอบด้วย Frontend ที่ใช้ Core คู่เดียวกัน ลองเปิดโครงเดิมทั้งพื้นที่บริษัทและพื้นที่ส่วนตัว ออก PDF กับ Word และลอง Summary กับหน้าถัดไปของ List ด้วยกุญแจที่มีสิทธิ์เฉพาะโครงที่เลือก
5. เมื่อต้องย้อนรุ่น ให้กู้ฐาน ไฟล์ การตั้งค่า และอิมเมจรุ่นเดิมจากชุดสำรองเดียวกัน แล้วตรวจงานเดิมและสิทธิ์อีกครั้ง

## อัปเกรดเป็น migration 065

สำรอง PostgreSQL ไฟล์ ฟอนต์ ภาพพื้นหลัง และการตั้งค่าพร้อมระบุอิมเมจเดิมก่อนเปลี่ยนรุ่น
กู้สำเนาแยกแล้วใช้ CLI ของ Service 0.6.5 รัน `migrate` ฐานที่อยู่บน 059 จะเพิ่ม 060–065
ฐาน 064 จะเพิ่มเฉพาะ `065_editor_origin_policy.sql` โดยคงรายชื่อเว็บเดิมและเริ่มแบบปิด
สำหรับสมาชิกแท็ก การเปรียบเทียบสิทธิ์ ร่างตามรหัสงาน ประวัติส่งตรวจ และการสลับโหมด
ตรวจว่าบัญชี ร่างเดิม รุ่นเผยแพร่ และสิทธิ์ที่กำหนดให้ Key โดยตรงยังอยู่ครบ
หากต้องย้อนรุ่นซอฟต์แวร์ ให้ระงับการเขียน เก็บงานที่เพิ่มหลังสลับรุ่น และกู้ฐาน
ไฟล์ การตั้งค่า และอิมเมจชุดเดิมเข้าด้วยกัน ห้ามต่ออิมเมจเก่ากับฐาน 065
รันซ้ำเพื่อยืนยันว่ารายการที่ต้องเพิ่มว่าง
จากนั้นเปิด Workspace และลองบันทึกร่าง ส่ง revision ให้ตรวจ และถอนสิทธิ์ขณะที่เปิด iframe

## ตรวจเมนูแท็กที่ทีมมอบ

ใช้ Frontend 0.1.5 คู่กับ Service 0.6.5 ตรวจว่า `GET /api/workspaces` ส่ง
`assignedTagsCustomer` เฉพาะบัญชีที่จัดการแท็กทีมได้ในบริษัทนั้น เมื่อเปิดคลัง
ต้องไม่มีคำขอรายชื่อแท็กทีม เปิดเมนูแล้วตรวจขอบเขตรายชื่อด้วยบัญชีที่มีสิทธิ์
บัญชีไม่มีสิทธิ์ต้องไม่ได้รายชื่อเมื่อเข้าลิงก์ตรง ส่วนการจัดการแท็กของบริษัทใช้สิทธิ์ของตนตามเดิม

## Editor ใน iframe

ตั้งค่า `FLOWDOC_EDITOR_EMBED_INTEGRATIONS` เป็น JSON array เฉพาะระบบที่อนุญาต
แต่ละรายการมี `keyId`, `workspaceId`, `parentOrigins` และ `templateIds` ระบุเว็บต้นทาง
แบบ origin ตรงตัว ใช้ HTTPS สำหรับเว็บจริง ค่าเริ่มต้นปิดการฝัง Editor

### ตั้งค่าเว็บรายกุญแจ

ในรายการเชื่อมต่อที่ต้องการมอบให้เจ้าของ Workspace จัดการเว็บ ให้กำหนด
`"ownerManagedOrigins": true` ถ้ายังไม่มีเว็บให้ใช้ `"parentOrigins": []` เพื่อเริ่มแบบปิด
รายการเดิมที่ไม่ได้มอบสิทธิ์จะใช้รายชื่อที่ผู้ดูแลกำหนดไว้ต่อไป
เจ้าของเลือก **ตั้งค่า iframe** ที่กุญแจของห้องนั้นใน Frontend 0.1.5 ได้
การเลือกเว็บไม่เปลี่ยน Workspace โครงที่อนุญาต หรือสิทธิ์ของ Tag

- แบบปิดรับเฉพาะเว็บในรายชื่อ ใส่หนึ่งเว็บต่อบรรทัด เช่น `https://portal.example.com`
  ระบุพอร์ตถ้ามี ห้ามใส่เส้นทางหรือเครื่องหมายดอกจัน รายชื่อว่างจะหยุดการฝัง
- แบบเปิดให้ backend ของลูกค้าเลือกเว็บตอนขอลิงก์ ตรวจสิทธิ์ผู้ใช้และงานก่อนทุกครั้ง
  ใช้ `parentOrigin` จากการตั้งค่าที่เชื่อถือได้ หลีกเลี่ยงการส่งต่อค่าจากเบราว์เซอร์โดยตรง
- ทั้งสองแบบผูกลิงก์กับเว็บเดียว ลิงก์ใช้ได้ครั้งเดียวภายในสองนาที
  เมื่อแก้กฎสำเร็จให้ขอลิงก์ใหม่ ลิงก์และเซสชันเดิมจะใช้ต่อไม่ได้
- หลังติดตั้ง ลองขอลิงก์จากเว็บ A แล้วฝังที่ B ก่อน เบราว์เซอร์ต้องบล็อกการฝัง
  กลับมาใช้ลิงก์เดิมที่ A ต้องเปิดร่างและบันทึกได้ ทดสอบสลับฝั่งและตรวจประวัติการเปลี่ยนกฎ

### สิทธิ์เอกสารและรหัสงาน

- โหมดเดิมกำหนด `users` เพื่อจับคู่รหัสผู้ใช้ภายนอกกับ UUID ของบัญชี Workspace
  ให้ Key มีสิทธิ์ `versions` และบัญชีที่จับคู่มีสิทธิ์แก้ไข ส่ง `externalUserId`
- โหมด `tag` ใช้สิทธิ์ `read`, `versions` และ `edit` บนโครงเดียวกัน
  ส่ง `externalJobId` ที่คงเดิมสำหรับงานนั้น ชื่อระบบ เว็บต้นทาง และรหัสงานจะปรากฏในประวัติ
- เมื่อต้องการย้าย Key เดิมที่ใช้ iframe ให้กำหนด `mode` เป็น `transition` พร้อม `users` เดิมก่อน
  ระบบรับรูปแบบคำขอตามโหมดปัจจุบันของ Key เท่านั้น

ให้ backend ของเว็บตรวจสิทธิ์ผู้ใช้ในงานนั้นก่อนเรียก `POST /flowdoc/v1/editor-sessions`
ด้วย Bearer Key ส่ง `templateId`, `sourceVersion`, `parentOrigin` และรหัสตามโหมดข้างต้น
ส่งเฉพาะ `launchUrl` ใช้ครั้งเดียวให้ iframe เก็บ Key ไว้ที่ backend เสมอ
หลังบันทึกให้ลองส่งตรวจ แล้วให้สมาชิกที่มีสิทธิ์อ่านและตรวจเปิดฉบับที่ส่งใน Workspace

### ย้ายและย้อนกลับด้วย Key เดิม

ให้เจ้าของเลือกแท็กและตรวจสิทธิ์ก่อนย้ายผ่านหน้าเชื่อมต่อ เปรียบเทียบผลค้นหา สรุปคลัง
รายละเอียด รุ่น และ Schema รายโครง ทดสอบร่าง iframe ด้วยรหัสงานในโหมดแท็ก
หากต้องย้อนกลับให้เจ้าของตรวจและยืนยันกลับไปใช้สิทธิ์เดิม แล้วเปิดร่างด้วยรหัสผู้ใช้เดิม
ทุกครั้งที่สลับโหมดให้ขอลิงก์ใหม่ ร่างบัญชีกับร่างตามรหัสงานเก็บแยกกัน
การย้อนโหมดเก็บสิทธิ์เดิมที่ยังมีผล เอกสารที่ทิ้งแล้วกู้คืนต้องให้สิทธิ์ใหม่
หากถอนแท็กที่จำเป็นหรือปิด Key การบันทึกและส่งตรวจจากเซสชันเดิมจะถูกปฏิเสธ

## นำเข้า PDF ใน Workspace

สร้างอิมเมจ Service ด้วย target `company-import` เพื่อรวม Poppler, Tesseract
ภาษาไทยและอังกฤษ และไลบรารีอ่าน PDF จากนั้นประกอบอิมเมจ Workspace กับ Frontend ที่ build แล้ว

```powershell
docker build --target company-import -t flowdoc-service:company-import .
node trials/permission/preview-build.mjs ../flowdoc-fontend flowdoc-service:company-import flowdoc-workspace:company-import workspace
```

ตั้ง `PDF_IMPORT_LAYOUT_REVIEW=1` เพื่อเปิดเส้นทางตรวจโครงจาก PDF ตั้ง
`PDF_IMPORT_FORM_CATALOG` เป็นพาธไปยังไฟล์ JSON ที่ผู้ดูแลติดตั้งแบบอ่านอย่างเดียว
รูปแบบไฟล์ `{ "version": 1, "forms": [...] }` ใช้รูปแบบเดียวกับคำสั่ง `run.mjs local`
แต่ละรายการระบุขนาดหน้า เส้น ป้ายข้อความ และตำแหน่งรูปที่ใช้จับคู่ พร้อมโครงและขอบเขตฟิลด์ของฟอร์ม

เมื่อหน้าที่เลือกตรงกับฟอร์มจบในหน้าเดียวกันครบทุกหน้า ระบบดึงข้อความและรูปประกอบ
ลงร่างที่แก้ไขได้ตามลำดับหน้า ใช้ได้กับหน้าที่มีข้อความฝังและหน้าที่ต้องอ่านด้วย OCR
ในไฟล์เดียวกัน เมื่อข้อมูลหรือภาพในหน้าที่เลือกไม่พอสำหรับจับคู่ ระบบจะแจ้งหน้าที่ต้องตรวจทานก่อนสร้างร่าง
โครงจากแค็ตตาล็อกใช้การจัดวางของฟอร์มที่ลงทะเบียนไว้ ผู้ใช้ตรวจผลจาก Preview และ PDF ที่ส่งออกได้

## คลังโครง EzySuite

ส่ง **กุญแจ API ของพื้นที่ทำงาน (Workspace API Key)** ใน `Authorization: Bearer <API_KEY>` ทุกคำขอ Service ใช้กุญแจระบุพื้นที่ทำงานและขอบเขตสิทธิ์

Service `0.6.2` ถอด `POST /flowdoc/v1/templates/{templateId}/render` และตัวนับ `withRenderAccess` ผู้ใช้เวอร์ชันก่อนหน้าให้เลือกโครงจากคลังและส่งคำขอออกไฟล์ผ่าน `POST /documents` ด้วยโทเค็นสำหรับออกเอกสาร

เริ่มใช้งานได้โดยเรียก `POST /flowdoc/v1/templates/search` ด้วยกุญแจ API และส่ง JSON `{}` เพื่อขอหน้าแรก เมื่อระบุ `workspaceId` ค่าต้องตรงกับพื้นที่ทำงานของกุญแจ API

- `GET /flowdoc/v1/template-catalog/summary` คืนจำนวนโครงที่การเชื่อมต่อมีสิทธิ์ดูรายการ
  ใน `total`, `published` และ `unpublished` โครงที่มีรุ่นเผยแพร่แล้วนับใน
  `published` แม้มีการแก้ร่างรุ่นถัดไป ตัวกรองค้นหาไม่มีผลต่อตัวเลข Summary
- `POST /flowdoc/v1/templates/search` ใช้ค้นหาโครงที่กุญแจมีสิทธิ์ดูรายการ
  ส่ง JSON `{}` เพื่อเปิดหน้าแรกได้ ฟิลด์ `q`, `isPublished`, `limit` และ `cursor` เป็นทางเลือก
  `q` ค้นบางส่วนของชื่อหรือ `docKey` ส่วน `isPublished` กรองตามการมีรุ่นเผยแพร่
  `limit` รับค่าตั้งแต่ 1 ถึง 100 ค่าเริ่มต้นคือ 25
  ผลตอบกลับมี `items` และ `nextCursor` แต่ละโครงคืน `templateId`, `docKey`, `name` และ `isPublished`
  โครงที่มีรุ่นเผยแพร่และกำลังแก้ร่างถัดไปมี `isPublished` เป็น `true`
  ส่ง `nextCursor` กลับเป็น `cursor` พร้อมคำค้น ตัวกรอง และ `limit` เดิมเพื่อโหลดหน้าถัดไป
  ค่า `null` หมายถึงครบแล้ว เมื่อเปลี่ยนคำค้นหรือตัวกรอง หรือ cursor หมดอายุ ให้เริ่มหน้าแรก
- ใช้ `GET /flowdoc/v1/templates/{templateId}/versions` เพื่อดูรุ่นที่เผยแพร่ตามสิทธิ์ของกุญแจ
- ใช้ `GET /flowdoc/v1/templates/{templateId}/schema` ด้วยสิทธิ์อ่าน Schema เพื่อดูตัวแปร
  ของรุ่นเผยแพร่ที่ Workspace เลือกไว้ หรือรุ่นเผยแพร่ล่าสุดหากยังไม่ได้เลือก
  `apiVersion` ระบุรุ่นที่คืนมา ถ้ากุญแจมีสิทธิ์และโครงยังไม่มีรุ่นเผยแพร่ จะได้
  `409 NO_PUBLISHED_VERSION` การบันทึกร่างใหม่ไม่เปลี่ยนตัวแปรของรุ่นเผยแพร่
- หากเปิด Service หลาย instance ให้ตั้ง `FLOWDOC_CATALOG_CURSOR_SECRET`
  เป็นค่าที่แชร์กันอย่างน้อย 32 ไบต์ ค่าเริ่มต้นสำหรับทดลองมีอายุเท่ากับ process
  และ cursor ที่ออกมีอายุ 10 นาที

### จาก Schema ไปยังการออกเอกสาร

อ่าน `key`, `type` และ `required` จาก Schema แล้วส่งชื่อกับค่าของตัวแปรใน JSON
ตัวแปรส่วนกลางอยู่ใน `data` ตัวแปรตามส่วนอยู่ใน `sections[].data`
ใช้ `sectionKey` จาก Schema และกำหนด `instanceKey` ให้ต่างกันในแต่ละรายการ
แม้เลือกรายการจาก section เดียวกัน

ตัวอย่างนี้ใช้โครง [contents-sections](../examples/contents-sections-template.json)
เมื่อเผยแพร่โครงตัวอย่างเป็นรุ่น 1 ให้บันทึก JSON นี้เป็น `payload.json`

```json
{
  "data": {"projectName": "Shared project"},
  "sections": [
    {"sectionKey": "S0001", "instanceKey": "I0001", "data": {"title": "Introduction"}},
    {"sectionKey": "S0002", "instanceKey": "I0002", "data": {"title": "Details"}},
    {"sectionKey": "S0003", "instanceKey": "I0003", "data": {"title": "Closing"}}
  ]
}
```

ส่ง `POST /documents` ไปยัง URL ออกเอกสารจากหน้า API ของโครง
ใช้ Bearer token สำหรับออกเอกสาร, `docKey` จากรายการโครงเป็น `Doc-Key`
และ `apiVersion` จาก Schema เป็น `Document-Version` เพื่อเลือกโครงรุ่นเดียวกับที่อ่านมา
Service อาจใช้รุ่นที่เลือกไว้สำหรับโทเค็นออกเอกสารเมื่อไม่ส่ง `Document-Version`

```sh
curl --fail -X POST "<DOCUMENT_SERVICE_URL>/documents" \
  -H "Authorization: Bearer <DOCUMENT_TOKEN>" \
  -H "Doc-Key: contents-sections" \
  -H "Document-Version: 1" \
  -H "Accept: application/pdf" \
  --form "payload=<payload.json;type=application/json" \
  --output document.pdf
```

## อัปเดตจาก0.5.2 เป็น0.5.5: เตรียมก่อนติดตั้ง

ส่วนนี้เป็นขั้นตอนเตรียมของรุ่น0.5.5 ไม่ใช่ผลว่าระบบที่ติดตั้งอยู่ถูกอัปเดตแล้ว.
การออก Git release ไม่เปิด API, ไม่รัน migration และไม่เปลี่ยนฐานหรือไฟล์เดิม.
Core/Service0.5.5 รับเฉพาะ model20; FlowDocMake0.3.1 ที่ตรึง0.5.2 ใช้แทน client
model20 ไม่ได้. FlowDocMake รุ่นใหม่ยังเป็น candidate ที่ต้องตั้งค่าแยกอย่างชัดเจน.

### เส้นทางแนะนำสำหรับระบบที่ยังอยู่ระหว่างเตรียมใช้งาน

1. ตรวจ snapshot/tag `v0.5.5`, Service package/lock และ `vendor/manifest.json`
   ให้ตรงกัน. รัน `node scripts/verifyVendor.mjs` กับ source ที่ตรึงไว้ก่อน build.
   เก็บ release0.5.2, image digest, config และ archive เดิมไว้ ไม่เขียนทับ tag.
2. เมื่อได้รับอนุญาตติดตั้ง จึงเก็บ backup DB และพื้นที่ staging/output/task/fonts
   ให้เป็นจุดเดียวกัน พร้อมรายการไฟล์/checksum และซ้อม restore บนสำเนาแยก.
   เก็บ credentials แยกจากรายงาน ไม่ใส่ connection string หรือ token ในหลักฐาน.
3. เตรียมฐานและ storage root ชื่อใหม่สำหรับ0.5.5. อย่าชี้ binary0.5.5 ไปที่ฐาน
   model18/19 เดิม หรือคัดลอกไฟล์ runtime/storage identity ของ task root เก่ามา
   เพื่อทำให้ระบบใหม่รับงาน. เก็บระบบเก่าและข้อมูลเก่าไว้สำหรับตรวจย้อนหลัง/ย้อนกลับ.
4. แปลงเฉพาะ template และข้อมูลตัวอย่างบนสำเนาด้วยตัวแปลง offline ที่ Project
   Control จัดไว้ (`tools/model20/convert-legacy-cli.mjs`); ระบุ SDK เก่า/ใหม่และ
   hash ที่ตรวจแล้ว. เริ่ม `--dry-run`, ตรวจผลและ mapping ก่อนเขียน output directory
   ใหม่. การเปลี่ยน `nodeModelVersion` เป็น20เฉยๆ ไม่ใช่การแปลง. ถ้าตัวแปลงปฏิเสธ
   TOC หรือโครงที่พิสูจน์ความเท่ากันไม่ได้ ให้หยุดและจัดทำแม่แบบนั้นใหม่โดยชัดแจ้ง.
5. รัน `migrate` ของ image0.5.5 เฉพาะฐานใหม่; ต้องครบ001–029. รันซ้ำแล้วไม่ควร
   มีรายการ applied ใหม่. นำเข้า/ตรวจ/เผยแพร่เฉพาะ template20ที่รับรองแล้ว; เริ่ม
   generation jobs/tasks ใหม่ ไม่ย้ายประวัติงานค้างหรือ diagnostics ให้ดูเหมือนงานใหม่.
6. เตรียม host isolation ตามหัวข้อด้านล่างก่อนเปิดงานที่ต้องรับประกัน512MiB/worker.
   ตรวจ `/health`, `/authoring/contract`, รุ่น Service/Core, archive/tree identity,
   PDF และ DOCX/receipt จริง รวมทั้งยอด diagnostics และ queue reservations.
   ทดสอบ cancel/retry กับงานจำลองก่อนเปิดรับผู้ใช้จริง. Word field refresh และ
   การตรวจรูปแบบ DOCX ยังเป็นอีกขั้น; MCP task ของ FlowDocMake ยังเป็น PDF-only.

### ขอบเขต migration และการย้อนกลับ

Migration029 ตรวจ current/version/snapshot/preview/prepared jobs ว่าเป็น20 และ
กำหนด ownership ของ formats. ถ้ายังพบ legacy จะปฏิเสธด้วย SQLSTATE `FD020`;
ไม่แปลง ไม่ลบ และไม่ relabel graph เดิม. Migration runner ใช้ transaction เดียว
ครอบ pending migrations ทั้งหมดของการเรียกครั้งนั้น: ถ้า029ล้มเหลว027/028ที่ทำ
ในการเรียกเดียวกันจะ rollback ด้วย. ส่วน migrationที่ commit ไว้ก่อนเริ่มคำสั่ง
ครั้งนี้ไม่ถูกย้อนกลับ. ห้ามแก้ checksum ของ001–028 หรือใช้ SQL down ที่ไม่มีสัญญารองรับ.

ถ้าตรวจหลังติดตั้งไม่ผ่าน ให้แยก/หยุดเฉพาะระบบใหม่ตามแผนที่ได้รับอนุญาต และคืน
image/config/DB/files จาก backup ชุดเดียวลง namespace แยกก่อนสลับกลับ.
ห้ามเปิด binary0.5.2 ทับฐานที่ migrate แล้ว หรือแก้ metadata migration เพื่อหลอกว่า
ย้อนแล้ว. ห้ามส่งเอกสารซ้ำอัตโนมัติเพียงเพราะ task failed: ตรวจ delivery evidence
และไฟล์ที่ client ได้รับก่อน. การสลับระบบ/หยุดบริการต้องมีคำอนุญาตติดตั้งแยก.

### Host worker prerequisites ของชุดที่ทดสอบใน Oracle lab

ผล512MiB/worker ใช้ `FLOWDOC_WORKER_ISOLATION=required`, profile `1g-2cpu`,
Linux cgroup v2 และ broker/anchor ที่ host จัดให้ภายใต้สิทธิ์/ownership ที่ Core
และ Service ตรวจจริง. กำหนด `FLOWDOC_WORKER_BROKER_SOCKET`,
`FLOWDOC_WORKER_ANCHOR` และ `FLOWDOC_WORKER_BOOTSTRAP_PYTHON` ให้ตรง host.
Worker leaf ต้อง memory.max536870912, swap.max0; Service aggregate budgetเดิม
คือ1GiB. ขาด broker, anchor, counters หรือสิทธิ์ที่ต้องใช้ให้ถือว่ายังไม่พร้อมรับงาน.

Compose เดิมไม่ได้สร้าง host broker/cgroup delegation เหล่านี้อัตโนมัติ. ค่า
worker isolation เริ่มต้นเป็น `disabled`; การเปิดแอปในโหมดนั้นไม่ใช่หลักฐานว่า
บังคับ512MiBต่อworkerแล้ว. ห้ามปิด guard หรือใช้สิทธิ์กว้างขึ้นเพื่อข้ามขั้นเตรียม.
ก่อนติดตั้งแบบ required ต้องตรวจ host-specific launcher/broker lifecycle และ
shutdown/recovery บนสำเนาในสภาพแวดล้อมปลายทาง; ผล lab ไม่แทนผลติดตั้งจริง.
อย่าคัดลอก path, anchor, PID หรือ cgroup ของ lab ไปใช้กับบริการเดิม.

### ข้อจำกัดที่ยังคงอยู่ใน0.5.5

DOCX ยังไม่รับรอง Word fidelity ทุกชนิด, font fallback ราย glyph, การทำนาย
ความสูงแถว/พื้นที่หน้าทั่วไป หรือ Module labelซ้ำพร้อม“ต่อ”ในหน้าใหม่.
ค่า XML เริ่มต้นยัง50000 nodes; UATเต็มชุดใน lab ที่ใช้ explicit override300000
ไม่ใช่ผลว่าผ่านค่าเริ่มต้น. เก็บข้อยกเว้นของเทสต์และ historical operator cases
ตามหลักฐาน Project Control. เริ่มเปิดใช้งานด้วยแม่แบบที่ตรวจรับแล้วและ PDFเป็นหลัก.

### เครื่องมือกู้ยอด diagnostics ของงานเก่า (candidate)

ใช้ `diagnostics-plan <taskId> <writer-evidence.json>` เพื่อสร้างแผนแบบอ่านอย่างเดียว
และ `diagnostics-apply <plan.json> <writer-evidence.json>` เพื่อใช้แผนหนึ่งงานโดยชัดแจ้ง
เครื่องมือไม่ migrate, render, ส่งเอกสารซ้ำ, เปิด Service หรือ cleanup ไฟล์
ผลลัพธ์ใช้รูปแบบ JSON Result เดียวกับ CLI เดิม

ขอบเขตรุ่นแรกคือประวัติ model20 จาก writer `flowdoc-service/f82d7c6` ที่ตรงกับ
byte identities ด้านล่าง หลักฐาน writer เป็น **คำรับรองของผู้ปฏิบัติงาน** ที่ต้อง
ตรวจจากประวัติการรัน/แพ็กเกจจริงก่อน ไม่ใช่ลายเซ็น runtime และไฟล์นี้เพียงอย่างเดียว
ไม่ได้พิสูจน์ว่า executable ใดเขียนงานนั้น รุ่น writer อื่นยังไม่รองรับ
เอกสารนี้ไม่อนุญาตให้รันกับข้อมูลจริงหรือถือว่า candidate พร้อมติดตั้ง

ตัวอย่างโครงไฟล์ writer-evidence.json (แทน taskId, SHA หลักฐาน, operator และ basis
ด้วยค่าที่ทบทวนแล้ว; ใช้ UTF-8):

```json
{
  "version": 1,
  "kind": "legacy-diagnostics-writer-attestation",
  "taskId": "REPLACE_WITH_EXACT_TASK_UUID",
  "writer": "flowdoc-service/f82d7c6",
  "sourceHashes": {
    "src/tasks/render.ts": "538523243585683b4e6e17f7cebebcb2720fa23ee8adf37f6e926627097fd6c5",
    "src/tasks/normalize.ts": "8ecea1faf3eadd826b1795ad73f4fe2396dd82683a0d40919b94f1f523b5072d",
    "src/tasks/public.ts": "98bb6e52654ce61e8a61da88eabee1365e38d084c46abdec521cd215abdd033a"
  },
  "sourceEvidenceSha256": "REPLACE_WITH_64_HEX_SHA256_OF_REVIEWED_SOURCE_EVIDENCE",
  "operator": "reviewed-operator",
  "basis": "Describe the independently reviewed execution/package evidence"
}
```

แผนผูกกับ system identifier ของ PostgreSQL, database OID, schema, taskId,
หลักฐาน writer และ snapshot digest การ apply ตรวจซ้ำภายใต้ task-row lock
โปรไฟล์สิทธิ์ที่พิสูจน์กับ candidate/schema028 บน PostgreSQL18 ในสำเนา lab คือ:

| สิทธิ์ | บัญชีวางแผน | บัญชีใช้แผน |
| --- | --- | --- |
| CONNECT ฐานเป้าหมาย และ USAGE schema public | ต้องมี | ต้องมี |
| SELECT schema_migrations เฉพาะ name, checksum | ต้องมี | ต้องมี |
| SELECT tasks, task_findings, task_events, task_resource_reservations | ต้องมี | ต้องมี |
| EXECUTE pg_catalog.pg_control_system() | ต้องมี | ต้องมี |
| UPDATE เฉพาะ tasks.id สำหรับ SELECT FOR UPDATE | ไม่มี | ต้องมี |
| INSERT เฉพาะ task_events: task_id, sequence, event_key, event_type, previous_state, new_state, actor, reason, detail | ไม่มี | ต้องมี |
| EXECUTE pg_catalog.uuidv7() สำหรับ default event id | ไม่มี | ต้องมี |

PostgreSQL ต้องการ UPDATE อย่างน้อยหนึ่งคอลัมน์เพื่อใช้ row lock แม้คำสั่งกู้
ไม่ UPDATE task เลย จึงจำกัดไว้ที่ id ซึ่ง identity guard เดิมปฏิเสธการเปลี่ยนค่า
ไม่ใช่สิทธิ์ UPDATE ทั้งตาราง การอ่าน snapshot ผ่าน to_jsonb ต้องอ่านทุกคอลัมน์
ในสี่ตารางนั้น โปรไฟล์นี้ไม่ให้ SELECT generation_jobs หรือ document_outputs
และไม่ให้ INSERT id/created_at ของ task_events โดยตรง

ผลทดสอบไม่ต้องใช้ uuidv7(interval), TEMP, CREATE, DELETE, ALTER, owner,
superuser, pg_monitor หรือ role membership อื่น และปฏิเสธการ SET ROLE เป็น owner
นี่คือโปรไฟล์ที่จำเป็นกับ implementation/schema และ catalog ACL ที่ทดสอบ
ไม่ใช่การรับรองสิทธิ์ขั้นต่ำสำหรับ PostgreSQL/schema รุ่นอื่น
หากอ่านตัวตนฐานข้อมูลไม่ได้ เครื่องมือจะปฏิเสธ ไม่มีการลดระดับการตรวจหรือขอสิทธิ์เอง
ไม่เพิ่มสิทธิ์ให้ผู้เรียกผ่าน HTTP และไม่ควรเผยแพร่คำสั่งนี้เป็น public API

ใช้กับเป้าหมายที่ได้รับอนุญาตและมีการควบคุม writer ของงานนั้นแล้วเท่านั้น
task-row lock ป้องกัน writer ที่ทำตามสัญญา Service เดิม ไม่ได้ fence DBA หรือ writer
ภายนอกที่ไม่ใช้ lock เดียวกัน การทบทวนสิทธิ์และการควบคุมงานจริงยังเป็นงานแยก

แผนที่ `decision=RECOVERABLE_EXACT` เท่านั้นจะมี `value.plan` ให้ใช้ต่อ ตัวอย่าง
PowerShell สำหรับสำเนาที่อนุญาตแล้ว โดย DATABASE_URL ต้องชี้สำเนานั้น:

```powershell
$result = node dist/cli.js diagnostics-plan $taskId .\writer-evidence.json | ConvertFrom-Json
if (-not $result.ok -or $result.value.decision -ne 'RECOVERABLE_EXACT') {
  throw 'No exact recovery plan; review the decision before proceeding'
}
$json = $result.value.plan | ConvertTo-Json -Depth 20
[IO.File]::WriteAllText((Join-Path $PWD 'diagnostics-plan.json'), $json, [Text.UTF8Encoding]::new($false))
# Review the plan and authorization before this separate write command.
node dist/cli.js diagnostics-apply .\diagnostics-plan.json .\writer-evidence.json
```

งานต้อง failed/expired, ไม่มี child/writer/lease ที่ถืออยู่, คืน queue slot แล้ว,
มี normalization และ finding ที่สอดคล้องกัน และจำนวนรายละเอียดต่ำกว่าเพดาน
เต็มเพดาน/ข้อมูลไม่ครบ/หลักฐานผิดรูปจะไม่มีแผนให้ใช้ ไม่เดายอดที่หายไป
มี ledger/summary อยู่แล้วหรือ preparation เป็นศูนย์จะไม่เขียนเพิ่ม
ไฟล์แผน/หลักฐานจำกัด64KiB และ evidence read budget8MiB เพื่อคงงบหน่วยความจำ

apply เพิ่มเฉพาะ immutable `preparation-finding` event ที่ระบุ
`legacy-reconstruction/1` และ proof/evidence digests ไม่เปลี่ยน task outcome,
findings, usage, jobs, outputs หรือ reservations การรันซ้ำตรวจ receipt เดิมทั้งชุด
แผนผิดฐาน/ข้อมูลเปลี่ยน/ยอดไม่ตรง/receipt ขัดกันจะปฏิเสธ และธุรกรรมล้มเหลว rollback
แผนและหลักฐานไม่ใช่กลไก authentication; ผู้ถือสิทธิ์ฐานข้อมูลยังต้องอยู่ในขอบเขต
ที่ได้รับอนุญาต ผลทดสอบบนสำเนาไม่ได้รับรอง eligibility ของข้อมูลจริง

การทบทวนสิทธิ์ยืนยันข้อจำกัดสองจุด: sourceEvidenceSha256/operator/basis เป็น
คำรับรองที่เครื่องมือไม่ตรวจย้อนถึง executable เอง และบัญชีที่มี INSERT คอลัมน์
ข้างต้นยังเขียน event/actor/detail ที่ทำให้เข้าใจผิดได้ด้วย SQL ตรง แม้ CLI จะมี
validation ครบ การจำกัดคอลัมน์ไม่ใช่การบังคับ task scope หรือ semantics ในฐานข้อมูล
จึงต้องใช้กับ operator ที่เชื่อถือได้ ไม่ใช้เป็นบัญชีแอปทั่วไปหรือมอบให้ผู้ใช้ที่ไม่ trusted
ถ้าต้องบังคับขอบเขตดังกล่าวที่ฐานข้อมูล ต้องทบทวนแบบ write gateway/policy แยก
ก่อนให้สิทธิ์จริง รอบตรวจสิทธิ์นี้ไม่ได้เพิ่ม gateway หรือเปลี่ยน runtime

Service 0.6.5 ชุดนี้ตรึง Core `0.6.2` ผ่าน vendor/manifest.json ให้ตรวจ checksum ก่อน
build. รองรับ DOCX เซลล์รวม, border none, Area สุดท้ายชิดล่าง และการปรับ
ขอบเซลล์ native โดยคง line height. ชุดทดสอบ Service รวมและคู่มือ/plugin ต้อง
ผ่านก่อนเรียกพร้อม release; ไม่ใช่ผลติดตั้งจริง. ดูข้อจำกัด DOCX ด้านท้าย.
หัวข้อที่ระบุ0.5.0 ด้านล่างอธิบายชุดส่งมอบก่อนหน้า ตัวตนแพ็กเกจ candidate
ปัจจุบันให้อ้าง `vendor/manifest.json` เป็นหลัก

ชุด development นี้ต้องใช้ FlowDocMake integration candidate ที่ผ่านการตรวจ
และตรึง Core archive SHA เดียวกับ vendor/manifest.json และ lock เท่านั้น
Prepared/default FlowDocMake0.3.1 ตรึง archive รุ่นก่อน แม้เลข Core จะเป็น0.5.2
เหมือนกัน จึงไม่ใช่คู่ที่ใช้แทนกันได้ ระบุ candidate version/source commit/hash
จาก generated inventory ทุกครั้ง ไม่แก้ profile เก่าหรือ installed cache ให้ผ่าน
ข้อมูลชุดติดตั้งในหัวข้อประวัติไม่ใช่หลักฐานสถานะเครื่องจริงในปัจจุบัน

ตารางเลือก `borderStyle:"thickThinWideGap"` และ `borderWidth:{value:0.35,unit:"pt"}`
เพื่อใช้เส้น B จาก Core โดยตรงทั้ง PDF/DOCX ได้แล้ว DOCX จำกัดเซลล์ข้อความ ASCII
ที่ไม่รวมเซลล์/ไม่ลงสีพื้น และข้อมูลหนึ่งบรรทัดต่อแถว หัวตารางใช้บรรทัดที่ระบุได้
กรณีเกินขอบเขตจะแจ้งข้อผิดพลาด ต้องสร้างใหม่หลังแก้ข้อความหรือฟอนต์ใน Word
เส้นปิดตารางระหว่างหน้าของ Word ยังไม่รับประกัน และยังไม่เปลี่ยน footer รอบนี้

### ชื่อไฟล์ PDF/DOCX ในชุดพัฒนา0.5.5

ตั้ง `defaultFileName` ในโครงเอกสารระดับเดียวกับ `docKey` ได้ ส่วนผู้เรียกส่ง
`fileName` ที่ root ของ JSON ใน multipart part `payload` ระดับเดียวกับ
`data`/`sections` โดย `Doc-Key` ยังเป็น HTTP header ตามเดิม เช่น

```json
{"fileName":"รายงาน CLIS 2602S","data":{},"sections":[]}
```

ตัวอย่างแสดงตำแหน่งชื่อเท่านั้น ต้องเติมข้อมูล Section ตามโครงจริง ชื่อทั้งสอง
ไม่ใส่นามสกุล ใช้ `Output-Format: DOCX` หรือ PDF ตามเดิมเพื่อเลือกนามสกุล
ลำดับคือชื่อที่ส่งมา → ชื่อเริ่มต้นของโครง → `document` ช่องว่างล้วนถือว่าไม่ส่ง
ระบบตัดช่องว่างหัวท้ายและ normalize Unicode เป็น NFC จำกัด200 code points/
240 UTF-8 bytes และตัวรับ request จำกัดข้อความชื่อก่อน trim ไม่เกิน240 bytes
ไม่รับชนิดข้อมูลอื่น อักขระควบคุม/format, path, อักขระหรือชื่ออุปกรณ์ต้องห้าม
ของ Windows, จุดท้ายชื่อ และนามสกุล `.pdf`/`.docx`

ค่าเริ่มต้นถูกตรึงตอนสร้าง task และชื่อจริงถูกตรึงตอน seal ก่อนเข้าคิว
แก้โครงภายหลังจึงไม่เปลี่ยนชื่องานเก่า สถานะ task/output และ artifact event
คืน `fileName` ที่ยังไม่มีนามสกุล ส่วน attachment header เติมนามสกุลแล้ว
ชื่อไทยใช้ `filename*` พร้อม fallback ASCII `document` สำหรับตัวอ่านรุ่นเก่า
ไม่ได้เปลี่ยนชื่อไฟล์จัดเก็บภายในหรือการวางเนื้อหาเอกสาร

ชื่อไฟล์เริ่มใช้ใน migration026; candidate ปัจจุบันต้องครบ029 งานเก่าที่ seal แล้วคงชื่อ `document`
การบันทึก/อ่าน/clone โครงและการเก็บ immutable version รักษาค่าเริ่มต้นไว้
ไม่มีการติดตั้งหรือเผยแพร่จริงในงานนี้; candidate ปัจจุบันรับเฉพาะ model20

ก่อนติดตั้ง0.5.5 ต้องสำรอง DB และ staging/output เป็นชุดเดียวพร้อม hashes
ตามขั้นตอน backup/recovery ด้านล่าง ทดสอบ restore ในฐานแยก แล้วใช้ CLI
สำหรับ development candidate ปัจจุบัน ใช้ `migrate` ของ image ที่ตรงกับ
vendor/source identity ของ candidate นี้ให้ครบถึง029; release v0.5.2 เดิมมีขอบเขตถึง026
ต้องแยกสองชุดนี้ด้วย source/image/checksum ไม่ใช้เลขรุ่นเพียงอย่างเดียว
ห้ามแก้หรือ renumber migration ที่เคยใช้แล้ว ทดสอบอัปเกรดในฐานแยกก่อนเสมอ
ตรวจ readiness, live Service/Core version/hash และลองออก PDF/DOCX พร้อมชื่อ
ภาษาไทย/ค่าเริ่มต้น/งานเข้าคิวหลังติดตั้ง ต้องอ่านไฟล์จริงและ receipt จนครบ
หากต้องย้อนกลับให้หยุด candidate แล้วคืน backup ทั้งชุดในฐาน/volumes แยก
กับ image รุ่นเดิม ไม่ย้อน SQL และไม่เปิด binary เก่าทับฐานที่ migrate แล้ว
รอบเตรียมนี้ตรวจเฉพาะ migration/API ในฐานทดสอบแยก ยังไม่ใช่ผล deploy
หรือผลการติดตั้งจริง

รุ่นนี้มีทางประมวลผล task (migration024) ใช้ Core0.6.2 จาก
vendor/manifest.json อ่านข้อมูลที่ normalize แล้วจากไฟล์ เตรียมภาพทีละรายการ
และส่ง feedback กับ PDF แบบ multipart โดยไม่รวม PDF ทั้งก้อนใน RAM.
มี `/documents` และ FlowDocMake manage_document_task เมื่อเปิด task credentials
อย่างชัดเจนตามท้ายคู่มือ ตัวรับ–ส่งต้องรอ write/finish จริงและ abort ต้องปิดการส่งที่ค้าง.
ทาง task รองรับ Linux/amd64 เท่านั้นใน candidate นี้; ไม่ใช่คำอนุญาตติดตั้ง.
Container ที่รัน task ต้องมี init เก็บกวาด process ลูก: Compose ที่ให้มาตั้ง
`init: true` ให้ API, registry และ verification แล้ว หากเปิดด้วย `docker run`
โดยตรงต้องใส่ `--init` ด้วย แม้เปลี่ยน entrypoint เป็น Node. ไม่รองรับ Node เป็น
PID1 สำหรับงาน task เพราะเมื่อ worker ถูก SIGKILL อาจเหลือ zombie.
หลัง build image ทดลอง ใช้ `FLOWDOC_REGISTRY_IMAGE` ระบุ image นั้นแล้วรัน
`npm run check:process-reaping` เพื่อตรวจการหยุดปกติและบังคับฆ่า worker.
หลักการเก็บ/หยุด/ล้างไฟล์และข้อจำกัดอยู่ในหัวข้อ Internal task processing ของ README.

Candidate เซลล์ชื่อกลุ่ม: ตรวจ `groupLabelSpans.version:1` ใน authoring contract
ก่อนส่ง rowGroups.groupLabel (model20/font schema1,2). Core package/checksum อยู่ใน
vendor/manifest.json; ชุดส่งมอบ Service0.5.0/Core0.5.0 ยังไม่ใช่คำอนุญาตติดตั้ง.
save/read และ snapshot ที่ตรึงแล้วคง declaration; job ตรึง revision/ข้อมูล/engine/font เดิม.
auto ตรวจฟอนต์รวม ` (ต่อ)`; fixed ไม่มีหน้าต่อและส่ง FORMAT_CONTENT_OMITTED
พร้อม groupId/groupIndex/itemIndex ของส่วนค้าง. ถ้าชื่อเต็มใส่ auto ไม่ได้
ให้ LAYOUT_FAILED reason group-label-does-not-fit; ไม่มี PDF บางส่วนให้ดาวน์โหลด.

Candidate model20 ใช้การ create/get/save/validate/preview definition ทั้งฉบับ.
ส่ง sections เป็นรายการ `{sectionKey,instanceKey,data,header?,footer?}` ตามลำดับ
ที่ต้องการพิมพ์ ใช้ definition ซ้ำได้เมื่อ instanceKey ต่างกัน; ไม่ส่งส่วนใดก็ไม่พิมพ์ส่วนนั้น.
หน้าปกต้องเป็น occurrence แรกและมีเพียงครั้งเดียว. Internal UUID ไม่ใช่ selector.
เลิก route/tool สร้าง Section, import Section และ clone template ของ19แล้ว;
ไม่มี alias20 ที่ทำงานไม่ครบ และ JSON ไม่ให้สิทธิ์ฟอนต์หรือ origin เพิ่มเอง.
fixed-height text ใช้ที่ flow root/top-level Area; overflow ล้มเหลว ไม่ตัด/ย่อข้อความ.
Format sizing.fixed แยกจากกรอบข้อความ และคงพฤติกรรมรายงานส่วนที่ไม่แสดง.
TOC ระบุ scope kind section/document ชัดเจน; scope section เป็นของ occurrence.
ยังไม่อนุญาต fixed ใน cell/repeat หรือ Area ซ้อน. ไม่มีการแปลง18/19ระหว่างรับงาน.
ใช้ migration029 กับ namespace ใหม่;001–028คง checksum เดิม. หลักฐานสิทธิ์ schema028
ที่เก็บด้านบนเป็นประวัติ ไม่ใช่การรับรองสิทธิ์ขั้นต่ำ029 ซึ่งต้องตรวจใน lab ปัจจุบัน.

## Authority Boundary

ช่วง2 เพิ่ม normalize และ findings ภายใน adapter กับ migration023: ใช้ Core
จากแพ็กเกจที่ตรึงไว้ อ่านไฟล์ทีละส่วนและคงค่า/ลำดับสมาชิก. ภาพมีหรือไม่มี assetKey
ใช้ได้; key ใช้เฉพาะ Section ของตน. ภาพหาย/เสีย/ขัดแย้งคงตัวแทนพร้อมเหตุผล
และจำนวนส่วนที่ไม่แสดง โดยไม่ทำข้อมูลรอบข้างหาย. ผลยังอยู่ validating ไม่เริ่ม job.
ตรวจ signature/ข้อมูลขนาด/ส่วนปิดไฟล์แล้ว; การถอดรหัสและเตรียมภาพเต็มเป็นงานช่วงถัดไป.

ฐาน task ช่วง1 ยังเป็น internal adapter เท่านั้น: migration022 เพิ่ม task,
การจองพื้นที่, metadata ไฟล์, events และ usage เมื่อจบงาน. ตัวรับเขียนเป็นช่วง
และหมดอายุสามชั่วโมงนับจากเวลาสร้าง; ตรวจ cleanup ทุกสิบวินาทีและกู้เมื่อเริ่ม
adapter ใหม่ โดยไม่ลบไฟล์ของ process ที่ยังทำงาน. ต้องเรียก stop ก่อนปิด pool.
ยังไม่มี public `POST /documents`, ไม่เริ่ม job และไม่ได้รับรอง Core input/PDF.
API task ต้องเปิด credentials อย่างชัดเจน; การจอง scratch/PDF ใช้ budget ของ task.

Owner: flowdoc-service. คู่มือนี้อธิบาย CLI, HTTP API และการทำงาน local ของโค้ด
ชุดพัฒนาปัจจุบัน ไม่ใช่การรับรอง production capacity; สถานะ release อยู่ใน Project Control
ขอบเขตและสถานะร่วมอยู่ใน flowdoc-project-control ที่
`docs/domains/flowdoc-page-system-roadmap-2026-10-10.md`
รูปแบบแม่แบบเป็นอำนาจของ Core ดู [คู่มือสร้างแม่แบบ](../../flowdoc-core/docs/template-guide.md)

คู่มือนี้ตาม Service 0.6.5/Core 0.6.2 อ้างอิงรุ่นที่เผยแพร่จาก snapshot และ
annotated tag หลังผ่านเกณฑ์ออกรุ่น ไม่อนุมานจากชื่อ image. candidate นี้รองรับ model20 ทั้ง font schemaVersion 1
(Sarabun เดิม) และ 2 (คลังฟอนต์). เลข schema, รุ่นฟอนต์, รุ่นแม่แบบ และรุ่น Service
เป็นคนละค่า. คำสั่ง publish ด้านล่างคือเผยแพร่เวอร์ชันแม่แบบ ไม่ใช่ Git release;
ผู้ดูแลต้องมีคำอนุญาตเผยแพร่แม่แบบนั้นก่อนใช้.

## หน้าทดลอง API ในเครื่อง

ตัวอย่างนี้อยู่ใน `examples/api-client` และรวมอยู่ในรุ่น 0.3.0 สำหรับทดลองในเครื่อง
ใช้ Node 24 บนเครื่อง พร้อม API ที่เปิดและ publish แม่แบบแล้วตามขั้นตอนด้านล่าง
ไม่มี Editor และไม่สร้างแม่แบบหรือแก้ DB ให้ผู้เรียก

```powershell
$env:API_BASE='http://127.0.0.1:4318' # พอร์ต API ของชุดทดลองที่เปิดไว้
$env:CLIENT_PORT='4053'
node examples/api-client/serve.mjs
```

เปิด `http://127.0.0.1:4053` แล้วตรวจการเชื่อมต่อ:

1. โหลดหรือวาง JSON คำขอ API ที่มี `docKey` และตัวแปร หากไม่ระบุ `version`
   หน้าเว็บจะอ่าน Contract แล้วตรึงเวอร์ชันนั้นให้ชุดที่เตรียม
2. ถ้ามีรูป เลือก PNG/JPEG และใส่ชื่ออ้างอิงให้ตรงกับค่าตัวแปรภาพใน JSON
   ค่าเริ่มต้นคือชื่อไฟล์ไม่มีนามสกุล เช่น `logo.png` ใช้ `"logo"` ในตัวแปรภาพ
   ระบบแทนค่าเฉพาะช่อง `image` ตาม Contract รวม scope/array/Area ไม่แทนข้อความปกติ
   รูปทั้งหมดในชุดต้องเลือกใหม่ถ้าเปลี่ยนชุด upload; ไม่ผสม resource จาก upload เก่า
3. เลือก 1, 2 หรือ 6 คำขอ แล้วกดเตรียมข้อมูล อัปโหลดทีละไฟล์และแยก uploadId
   ต่อคำขอ เพื่อลดการชนเพดาน upload streams และไม่ให้ replay กลายเป็นงานเดียว
4. กดส่งชุดที่เตรียมแล้วเพื่อเรียก POST ใกล้กัน แต่ตัวประมวลผลยังทำทีละงาน
   การแก้ JSON หลังเตรียมไม่เปลี่ยนชุดที่เตรียมไว้ ต้องกดเตรียมใหม่
5. ดูสถานะจริงและรายละเอียด API; สำเร็จแล้วกดดาวน์โหลดเอง ไฟล์อาจหายหลังรับสำเร็จ
   หรือเมื่อหมดอายุ ตามการตั้งค่า Service ไม่มีการดาวน์โหลดล่วงหน้าหรือ retry POST

หน้าเว็บไม่เก็บ JSON/รูปใน localStorage การรีเฟรชทำให้รายการบนหน้าหาย แต่ job
บนระบบยังทำต่อ จด jobId เพื่อติดตามใหม่ได้ การติดตามหยุดหลัง 10 นาทีหรือเน็ตขาด
กดติดตามอีกครั้งด้วยรหัสเดิมได้ หากการส่ง POST ขาดตอนอาจรับงานไปแล้ว อย่าส่งซ้ำ
โดยไม่ตรวจสอบ คิวเต็ม/ข้อมูลผิด/รูปหมดอายุแสดง code และ path จาก API
รูปที่เตรียมแล้วแต่ไม่ส่งจะถูกเก็บกวาดตามอายุ upload ของ Service

ตัวช่วยเปิดหน้าเว็บรับเฉพาะ loopback และ API เป้าหมายที่กำหนดตอนเริ่ม ไม่ใช่ public
proxy; ไม่เพิ่ม CORS หรือ static route ให้ production Service ปิดด้วย Ctrl+C
การทดสอบข้อผิดพลาดของตัวอย่าง: `npx vitest run tests/api-client.test.mjs`

## 1. เริ่มต้นและออก PDF แรก

ตัวอย่าง area-document ในข้อ1–5 แปลงเป็น model20แล้ว. sections เป็นรายการ
sectionKey/instanceKey ตาม contract; อ่านค่าที่ประกาศจริง ห้ามเดา key จากชื่อหรือ UUID.

ใช้ Docker Desktop แบบ Linux containers บนเครื่อง x64 และ PowerShell 7
เปิด terminal ในโฟลเดอร์ flowdoc-service ที่มีโค้ด Service 0.6.5
ไม่ต้องติดตั้งฐานข้อมูล Python หรือ Core แยกบนเครื่อง เพราะ image รวมไว้แล้ว
การ build ครั้งแรกต้องเชื่อมต่ออินเทอร์เน็ต

Compose และ `.env.example` ใช้ `flowdoc-service:0.6.5` สำหรับ registry กับ API
และ `flowdoc-service-tests:0.6.5` สำหรับการทดสอบ ถ้ามีไฟล์ env เดิม
ให้ตรวจ `FLOWDOC_REGISTRY_IMAGE` และ `FLOWDOC_VERIFY_IMAGE` เพราะค่าที่ตั้งไว้มีผลแทนค่าเริ่มต้น
ตัวอย่างด้านล่างใช้ชื่ออิมเมจแยกสำหรับการทดลอง ให้ตรวจ source, Core pin และ image ID ของชุดที่ build
ไม่คัดลอกไฟล์ env ใหม่ทับการติดตั้งเดิม และไม่ใช้ขั้นตอนทดลองนี้อัปเกรดข้อมูลจริง

สร้างไฟล์ตั้งค่าทดลองครั้งเดียว เก็บไฟล์นี้ไว้ ไม่ส่งรหัสผ่านไปกับรายงาน:

```powershell
if (Test-Path .env.manual) { throw '.env.manual มีอยู่แล้ว ให้ใช้ไฟล์เดิม' }
$manualPassword = [guid]::NewGuid().ToString('N')
@(
  "FLOWDOC_DB_PASSWORD=$manualPassword"
  'FLOWDOC_REGISTRY_IMAGE=flowdoc-service:manual-0.6.5'
  'FLOWDOC_API_PORT=4318'
  'EXPORT_RETAIN_FILES=false'
) | Set-Content -Encoding utf8 .env.manual
$dc = @('compose', '--env-file', '.env.manual', '-p', 'flowdoc-manual')
docker @dc build registry
docker @dc up -d --wait db
docker @dc run --rm registry migrate
docker @dc run --rm registry draft-import examples/area-document-template.json
docker @dc run --rm registry publish tpl-area-document manual-first
docker @dc run --rm registry show area-document 1
docker @dc up -d api
```

ตรวจแต่ละคำสั่งว่าจบสำเร็จก่อนทำขั้นถัดไป ฐานข้อมูลและไฟล์อยู่ใน volumes
ของ project `flowdoc-manual` หาก port 4318 ใช้อยู่ ให้เปลี่ยนค่าก่อนเริ่ม API
เปิด terminal ใหม่ให้กำหนด `$dc` อีกครั้ง ไม่ต้องสร้างรหัสผ่านหรือ import ซ้ำ
`CURRENT_EXISTS` หมายถึงมีฉบับแก้ไขอยู่แล้ว ไม่ใช่คำสั่งแทนที่ข้อมูลเดิม
`migrate` ของ candidate นี้ต้องครบ001–029;029ปฏิเสธข้อมูลเก่าโดยไม่เปลี่ยนแปลงข้อมูล
ใช้ namespace ใหม่หลังแปลง template อย่างชัดเจน และอย่าอัปเกรดระบบที่ติดตั้งอยู่จากคู่มือนี้
และการรันซ้ำที่ครบแล้วไม่ควรมีรายการ applied ใหม่. ห้ามแก้ SQL migration ที่ใช้แล้ว.
ตัวอย่างแรกใช้ Sarabun เดิม จึงยังไม่ต้องนำเข้าคลังหรือเปิดสิทธิ์ admin.

รอ `/health` ตอบสำเร็จ แล้วส่งข้อมูลตัวอย่าง:

```powershell
$base = 'http://127.0.0.1:4318'
Invoke-RestMethod "$base/health"
$contract = Invoke-RestMethod "$base/templates/area-document/contract?version=1"
$contract.value | ConvertTo-Json -Depth 100
$request = Get-Content examples/area-document-request.json -Raw
$receipt = Invoke-RestMethod "$base/jobs" -Method Post `
  -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($request))
$jobId = $receipt.value.jobId
$deadline = (Get-Date).AddMinutes(5)
do {
  Start-Sleep -Milliseconds 500
  $job = Invoke-RestMethod "$base/jobs/$jobId"
  if ((Get-Date) -gt $deadline) { throw "ยังไม่เสร็จ ให้ตรวจ job $jobId ต่อ" }
} while ($job.value.status -in @('queued', 'running'))
$job | ConvertTo-Json -Depth 100
if ($job.value.status -ne 'succeeded') { throw 'ออกเอกสารไม่สำเร็จ ดู diagnostics ของ job' }
New-Item -ItemType Directory -Force artifacts/manual | Out-Null
Invoke-WebRequest "$base/jobs/$jobId/pdf" -OutFile artifacts/manual/first.pdf
```

อ่าน warnings แม้สถานะ succeeded และเปิด PDF ที่บันทึกไว้ตรวจเนื้อหา
ค่าเริ่มต้นลบ PDF ฝั่งเซิร์ฟเวอร์หลังส่งสำเร็จ การดาวน์โหลดซ้ำจึงอาจได้ 410
ไฟล์ที่บันทึกลงเครื่องยังอยู่ ใช้ `docker @dc stop` เมื่อลองเสร็จ และ
`docker @dc up -d api` เพื่อกลับมาใช้ข้อมูลเดิม อย่าลบ volumes ถ้าต้องการเก็บแม่แบบ

## 2. ผู้สร้างแม่แบบกับผู้เรียก API ทำคนละส่วน

ผู้สร้างกำหนดโครงหน้า node รูปแบบย่อย ตัวแปร และตัวอย่าง แล้ว publish เวอร์ชัน
ผู้เรียก API ส่งเฉพาะข้อมูลตาม contract ไม่ต้องส่งกราฟ node หรือจัดตำแหน่งเอง

```json
{
  "docKey": "area-document",
  "version": 1,
  "data": {},
  "sections": {
    "main": {"data": {"details": [
      {"format": "meeting", "data": {"companies": [
        {"name": "บริษัทตัวอย่าง", "members": [{"name": "ผู้เข้าร่วม"}]}
      ]}}
    ]}}
  }
}
```

`data` เป็นค่ากลาง ส่วน `sections[0].data.details` เป็นค่าของ Area ที่ประกาศไว้
ระบุ version เพื่อให้ได้แม่แบบเดิมเสมอ หากไม่ส่ง ระบบเลือกเวอร์ชันล่าสุดครั้งเดียว
ตอนรับงานและล็อกไว้กับ job การ publish ใหม่ไม่เปลี่ยน job ที่รับไปแล้ว

## 3. แก้ฉบับปัจจุบันและสร้างเวอร์ชัน

CLI ตอบ JSON envelope ที่มี `ok`, `value` หรือ `issues` ตรวจผลก่อนใช้ `value`

```powershell
$draft = (docker @dc run --rm registry draft-show tpl-area-document) | ConvertFrom-Json
if (!$draft.ok) { throw ($draft | ConvertTo-Json -Depth 100) }
New-Item -ItemType Directory -Force artifacts/manual-input | Out-Null
$draft.value | ConvertTo-Json -Depth 100 | Set-Content -Encoding utf8 artifacts/manual-input/current.json
```

แก้ไฟล์ `current.json` โดยรักษา ID และ revision เดิม จากนั้น:

```powershell
$inputFolder = (Resolve-Path artifacts/manual-input).Path
docker @dc run --rm -v "${inputFolder}:/input:ro" registry draft-save /input/current.json
docker @dc run --rm registry publish tpl-area-document manual-second
```

โหลด draft ใหม่ทุกครั้งหลัง save เพื่อรับ revision ล่าสุด การ save ด้วย revision เก่า
ถูกปฏิเสธ เปลี่ยน key ของตัวแปรให้คง ID และแก้ binding ที่อ้าง key นั้นด้วย
publish ตรวจความถูกต้องก่อนสร้าง snapshot แยก พร้อม ID ใหม่และเลขเวอร์ชันถัดไป
request ID เดิมของ template เดิมคืนเวอร์ชันเดิม เป็นการ retry ไม่ใช่สร้างเวอร์ชันใหม่
ใช้ request ID ใหม่เมื่อตั้งใจออกเวอร์ชันใหม่ การแก้/ลบ current ไม่เปลี่ยน snapshot

แม่แบบใหม่ใช้ไฟล์แบบ [examples/area-document-template.json](../examples/area-document-template.json)
mount โฟลเดอร์แบบข้างบนแล้ว `draft-import /input/template.json`
ส่วน `register` เป็นทางรับแม่แบบพร้อมเลขเวอร์ชันที่กำหนดเอง ไม่ใช่ workflow แก้ draft
อย่าแก้ DB โดยตรงเพื่อข้าม validation หรือเพิ่มเลขเวอร์ชันเอง

## 4. ภาพ: รับให้ครบก่อนสร้าง job

ตัวแปร `image` รับ resource UUID ไม่รับ URL หรือ Base64 โดยตรงใน `/jobs`
รับ JPEG/PNG ผ่าน upload แล้ว finalize ก่อน; ready หมายถึงรับข้อมูลครบ
การดาวน์โหลด URL, ตรวจภาพและลดขนาดเกิดในขั้นเตรียมทรัพยากรของ job

1. `POST /uploads` ส่ง manifest พร้อม requestKey และรายการภาพ
2. อ่าน uploadId และ resourceId ที่ระบบคืน
3. ส่ง binary ไป `PUT /uploads/{uploadId}/items/{resourceId}/content`
4. `POST /uploads/{uploadId}/finalize`
5. ส่ง `/jobs` พร้อม uploadId และใส่ resourceId ลงตัวแปร image

ตัวอย่าง manifest ไฟล์ (byteSize ต้องตรงกับจำนวนไบต์จริง):

```json
{"requestKey":"my-upload-001","items":[
  {"key":"photo","source":"upload","mediaType":"image/jpeg","byteSize":12345}
]}
```

หากติดตั้ง Node 24 ไว้ ใช้ตัวช่วยที่ทำขั้นตอน 1–4 ให้แล้ว:

```powershell
node examples/upload-client.mjs C:/images/photo.jpg image/jpeg http://127.0.0.1:4318
```

หรือประกาศ URL ด้วย `{"key":"photo","source":"url","url":"https://example.com/photo.jpg"}`
URL ต้องเข้าถึงได้โดยไม่ส่ง credentials; รูปที่ต้อง login ให้ผู้เรียกโหลดแล้ว upload
Base64 ขนาดเล็กส่ง `{ "data": "..." }` ไป endpoint `/base64` แทน `/content`
ใช้ข้อมูล Base64 ล้วน ไม่เติม `data:image/...;base64,`

ไฟล์รับได้เริ่มต้น 50 MiB ต่อรูป, 200 MiB ต่อชุด, 20 รายการ; Base64 1 MiB หลังถอดรหัส
ขนาดไฟล์ที่รับได้ไม่รับประกันว่าภาพจะผ่านงบ decode ทุกภาพ ภาพเสีย/URL โหลดไม่ได้
อาจได้ PDF พร้อมกรอบว่างและ warning ระบบเตรียมภาพที่ 200 DPI แบบรักษาสัดส่วน
ไม่ขยายพิกเซลต้นฉบับให้ใหญ่ขึ้นเพื่ออ้างว่าคมกว่าเดิม

## 5. ลอง Area พร้อมภาพ

```powershell
docker @dc run --rm registry draft-import examples/area-template.json
docker @dc run --rm registry publish area-demo area-first
Invoke-RestMethod "$base/templates/area-demo/contract?version=1"
```

นำ ID ที่ได้จาก upload มาแทนข้อความตัวอย่าง แล้วส่งเหมือนขั้นตอน `/jobs` ข้างต้น:

```json
{
  "docKey": "area-demo", "version": 1, "uploadId": "UUID ของชุด upload",
  "data": {},
  "content": [{"format":"evidence","data":{"details":[
    {"format":"notice","data":{}},
    {"format":"evidence","data":{"photo":"resource UUID","caption":"ผลทดสอบ"}}
  ]}}]
}
```

`details` คือ key ของตัวแปร area ที่ผู้สร้างตั้ง; `format` ข้างในเลือกชื่อโครงย่อย
ที่ area นั้นรองรับ ไม่ใช่ ID ของ node อ่าน `areaFormats` ใน contract ร่วมกับ
`areaId` ของตัวแปร เพราะคนละ area อาจมีโครงย่อยชื่อเหมือนกันได้
`[]` หมายถึงไม่มีรายการ และไม่เหมือนแม่แบบที่ประกาศ area โดยไม่มีโครงย่อยรองรับ
รายการย่อยผิดหรือชื่อไม่รู้จักถูกข้ามพร้อม warning จึงต้องตรวจผลทุกครั้ง

## 6. สถานะ ข้อผิดพลาด และอายุข้อมูล

| สิ่งที่ตรวจ | ความหมาย |
| --- | --- |
| queued / running | รับงานแล้ว / กำลังทำ |
| processing.stage | preparing-resources, rendering, complete หรือ failed |
| processing.completed / total | จำนวนช่องภาพที่เตรียม ไม่ใช่เปอร์เซ็นต์ทั้งเอกสารหรือ ETA |
| succeeded | มีผลลัพธ์ แต่ต้องอ่าน warnings |
| failed | อ่าน diagnostics ก่อนแก้ข้อมูล/ลองใหม่ |
| outputAvailable / downloadUrl | ยังมีไฟล์ให้รับหรือไม่ |
| 400 | เช่น JSON เสีย หรือ key ซ้ำ แม้สะกดด้วย escape ต่างกัน |
| 413 | request เกินขนาดที่กำหนด |
| 422 | เช่น required ขาด, type ผิด หรือ resource ไม่ตรงชุด |
| 404 | ไม่พบสิ่งที่เรียก เช่น template/version/job |
| PDF 409 / 410 | ยังไม่พร้อม / ไฟล์ถูกใช้หรือลบแล้ว |

คำขอที่ไม่ผ่าน validation ไม่สร้าง job; ไม่แปลงชนิดข้อมูลให้เงียบ ๆ
งานที่ใช้ upload เดิม retry ด้วยข้อมูล/เวอร์ชันเดิมคืน job เดิม แต่เปลี่ยนข้อมูลจะ conflict
การ retry ไฟล์ upload ที่สำเร็จแล้วต้องเป็นไบต์เดิม; การรับไฟล์ขาดให้ส่งทั้งไฟล์ใหม่
ไม่มีระบบ resume ตาม byte offset

ชุด upload ที่ยังไม่ claim หมดอายุเริ่มต้น 1 ชั่วโมงตามนโยบาย idle/ready
เมื่อผูกกับ job แล้วจะรักษาข้อมูลระหว่างรอ/ทำงานและอีก 1 ชั่วโมงหลังจบ
PDF ใช้นโยบายแยก: `EXPORT_RETAIN_FILES=false` ลบหลังส่งสำเร็จ
ถ้า true เก็บดาวน์โหลดซ้ำตาม `EXPORT_FILE_TTL_HOURS` (เริ่มต้น 24 ชั่วโมง)
ไฟล์ที่ยังไม่มีใครรับมี `EXPORT_TEMP_FILE_TTL_HOURS` เริ่มต้น 24 ชั่วโมง
เปลี่ยน env แล้ว recreate API; นโยบายใหม่ใช้กับผลลัพธ์ใหม่

API export ตัวอย่างนี้เป็น localhost และมี coordinator เดียว ประมวลผลเอกสารเรียงกัน.
authoring/admin ใช้ token และ principal แยกตามส่วนคลังฟอนต์ด้านล่าง;
ไม่ได้เพิ่มระบบบัญชีผู้ใช้หรือหน้า admin.
หลัง restart งาน queued ทำต่อ แต่งาน running ที่ถูกตัดจบเป็น PROCESS_INTERRUPTED
รายละเอียด configuration และการทดสอบอยู่ใน [README](../README.md)
ชุด0.5.0 เพิ่ม DOCX แบบ opt-in แต่ไม่รวมหน้าแก้ไขเอกสารหรือ SLA งานพร้อมกันจำนวนมาก; รองรับ model20 ตาม contract


## รูปแบบแม่แบบ model20

candidate นี้รับเฉพาะ `nodeModelVersion:20`; font schemaVersion1/2 เป็นคนละค่า.
ใช้ migration029; ข้อมูลเก่าต้องแปลงอย่างชัดเจนลง namespace ใหม่ ไม่เปลี่ยนเลขรุ่น
หรือลบ/เขียนทับ template/job เก่าระหว่างอัปเกรด. ข้อมูลไม่ตรงสัญญาจะถูกปฏิเสธ.

ดูคู่ template/request ใน examples/area-document. definition มี UUID id,
sectionKey, label/nameBase, authored/blank source และ inputSchema โดยไม่มี key/formats.
ส่ง sections เป็น `{sectionKey,instanceKey,data,header?,footer?}` ตามลำดับที่ต้องการ.
Area ยังเป็นรายการ `{format,data}`; graph/ฟอนต์/ภาพและงบเดิมไม่เพิ่มเพดาน.

## 0.3.0: คิวเต็มและงานล้มเหลว

รุ่น 0.3.0 รวมการจำกัดคิวและการจัดการงานที่ถูกขัดจังหวะดังนี้
ระบบยังสร้างเอกสารทีละงาน โดย `JOB_MAX_OUTSTANDING=10` จำกัดจำนวนงานที่
`queued` รวมกับ `running` ไม่เกิน 10 งาน เปลี่ยนค่าได้ผ่าน environment
ของ server หรือ Compose แล้วสร้าง API container ใหม่ ค่าเป็นจำนวนเต็มบวก
นี่เป็นเพดานรับงาน ไม่ใช่คำรับรองว่าจะสร้าง 10 เล่มเสร็จภายในเวลาที่กำหนด

| สิ่งที่พบ | ความหมายและการจัดการของผู้เรียก |
| --- | --- |
| POST /jobs ได้ 202 พร้อม jobId | รับงานแล้ว เก็บ jobId และติดตาม GET /jobs/:jobId |
| POST /jobs ได้ 503 QUEUE_FULL | คิวเต็ม ไม่สร้างงานหรือผูกชุดรูปใหม่ รอแล้วลองอีกครั้งได้หากชุดรูปยังไม่หมดอายุ |
| POST /jobs ได้ 503 UNAVAILABLE | ตัวประมวลผลไม่พร้อม ให้รอบริการกลับมาก่อน |
| อัปโหลดได้ 429 UPLOAD_BUSY | ช่องอัปโหลดเต็ม แยกจากจำนวนงานในคิว |
| GET /jobs/:jobId ได้ status failed | งานจบแบบล้มเหลว อ่าน errors; ไม่ควร polling รอ PDF ต่อ |
| errors มี PROCESS_INTERRUPTED | งานกำลังทำถูกขัดจังหวะ เมื่อเริ่ม processor ใหม่จะระบุว่าล้มเหลว ไม่ทำซ้ำอัตโนมัติ |
| errors มี RENDER_FAILED | การสร้างเอกสารล้มเหลวหรือเกินขีดจำกัด รหัสนี้ไม่ได้ระบุว่าเป็น timeout ทุกครั้ง |

งานที่สำเร็จหรือล้มเหลวไม่กินช่องคิวอีก ส่วนงาน queued ที่ยังไม่ได้เริ่มจะรอ
processor กลับมาทำต่อ ชุดอัปโหลดที่ผูกกับงาน queued/running ได้รับการเก็บตาม
กติกาของงาน ต่างจากชุดรูปที่ยังไม่ได้ผูกงานและยังหมดอายุตามปกติ

คำขอเดิมที่ใช้ uploadId และข้อมูลเหมือนเดิมคืนงานเดิม แม้คิวเต็มหรือ
งานเดิมล้มเหลวแล้ว จึงไม่ใช่คำสั่งทำงานใหม่ หากต้องสร้างงานใหม่ที่มีรูป
ให้สร้างชุดอัปโหลดใหม่แล้วส่งคำขอใหม่ ไม่เปลี่ยนข้อมูลแอบใช้ uploadId เดิม

ถ้าส่ง POST แล้วการเชื่อมต่อขาดก่อนรู้ผล อย่าถือว่ายังไม่มีงานและส่งซ้ำทันที:
คำขอแรกอาจถูกยอมรับแล้ว งานไม่มีรูปยังไม่มีการป้องกันคำขอซ้ำแบบทั่วไป
ระบบไม่ได้ลอง POST ซ้ำให้อัตโนมัติ และยังไม่รับรองลำดับการกดพร้อมกัน
เป็นลำดับเสร็จงานหรือมีเวลาเสร็จโดยประมาณ

เมื่อ status เป็น succeeded ให้ตรวจ outputAvailable ก่อนดาวน์โหลดตาม downloadUrl
ไฟล์ชั่วคราวถูกลบหลังส่งสำเร็จตามค่าเริ่มต้น การดาวน์โหลดซ้ำคืน 410
อย่าแปลว่างานสร้างล้มเหลวเพียงเพราะไฟล์ถูกใช้ไปหรือหมดอายุแล้ว

## 7. เปิดคลังฟอนต์และเครื่องมือผู้ดูแลใน 0.4.0

รุ่นแรกใช้เครื่องมือผู้ดูแล ยังไม่มีหน้า admin. รับเฉพาะ static TTF พร้อม license
และหลักฐาน Google Fonts; ไฟล์อยู่ในคลังของ Service เสมอ ไม่โหลด Google Fonts
ระหว่างสร้าง PDF. การเพิ่ม face ภายหลังเป็นรุ่นฟอนต์ใหม่ ไม่แก้ชุดที่เคยออกใช้แล้ว.
README อธิบาย API; ส่วนนี้เป็นลำดับปฏิบัติสำหรับผู้ดูแล.

Base `compose.yaml` ยังไม่ส่ง token ให้ API. สำหรับชุดทดลองใหม่ในข้อ 1 ให้เก็บ
token คนละค่าที่มีอย่างน้อย 32 ตัวอักษรและ principal ไว้ใน `.env.manual`:

```powershell
if (Select-String -Path .env.manual -Pattern '^(AUTHORING_TOKEN|FONT_ADMIN_TOKEN)=' -Quiet) {
  throw 'มี token แล้ว ให้ใช้ค่าเดิม ไม่สร้างทับ'
}
$manualAuthoringToken = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
$manualFontAdminToken = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
@(
  "AUTHORING_TOKEN=$manualAuthoringToken"
  'AUTHORING_PRINCIPAL=manual-author'
  "FONT_ADMIN_TOKEN=$manualFontAdminToken"
  'FONT_ADMIN_PRINCIPAL=manual-font-admin'
) | Add-Content -Encoding utf8 .env.manual
```

เก็บไฟล์เฉพาะผู้ดูแล ไม่ commit หรือแนบรายงาน. บันทึก YAML ต่อไปนี้เป็น
`artifacts/manual-input/fonts.compose.yaml` (สร้างโฟลเดอร์ก่อน); ไม่มีค่าลับใน YAML:

```yaml
services:
  api:
    environment:
      AUTHORING_TOKEN: ${AUTHORING_TOKEN:?Set AUTHORING_TOKEN}
      AUTHORING_PRINCIPAL: ${AUTHORING_PRINCIPAL:?Set AUTHORING_PRINCIPAL}
      FONT_ADMIN_TOKEN: ${FONT_ADMIN_TOKEN:?Set FONT_ADMIN_TOKEN}
      FONT_ADMIN_PRINCIPAL: ${FONT_ADMIN_PRINCIPAL:?Set FONT_ADMIN_PRINCIPAL}
      FONT_STORAGE_DIR: /app/staging/fonts
```

```powershell
$dc = @('compose', '--env-file', '.env.manual', '-p', 'flowdoc-manual',
  '-f', 'compose.yaml', '-f', 'artifacts/manual-input/fonts.compose.yaml')
docker @dc run --rm registry migrate
docker @dc up -d api
```

ใช้ `$dc` ชุดนี้สำหรับคำสั่งต่อไปใน project เดิม. `staging` volume ของ Compose
เก็บ `/app/staging/fonts` ด้วย จึงต้องสำรองทั้งไฟล์และ DB คู่กัน. ถ้าแยก API/worker
ต้องอ่านคลังชุดเดียวกัน. admin config ขาดบางส่วนหรือ token ซ้ำกับ authoring
ทำให้เริ่มบริการไม่ผ่าน; ไม่ตั้ง admin ทั้งคู่จะปิด admin routes.
authoring token ใช้ admin routes ไม่ได้ (403); อย่าส่ง admin credential ให้ AI.

เครื่องมือผู้ดูแลรันบน host หลัง `npm ci --ignore-scripts` และ `npm run build`:

```powershell
$env:FONT_ADMIN_BASE_URL = 'http://127.0.0.1:4318'
# กำหนด FONT_ADMIN_TOKEN ใน environment จากค่าลับเดิมด้วยวิธีของผู้ดูแล
node dist/fonts/cli.js show --request artifacts/manual-input/font-show.json
```

`font-show.json` ใช้รูปแบบ `{"entity":"release","id":"<release UUID ที่มีจริง>"}`;
แทนค่าตัวอย่างก่อนใช้. CLI คืน `ok/value/issues`; ถ้า `ok:false` หยุดและอ่าน code.
token ส่งใน header ไม่ใช่ argument. เรียก localhost หรือ HTTPS ตามข้อจำกัด client.

| ลำดับ | คำสั่งและข้อมูลที่ต้องเตรียม |
| --- | --- |
| 1 | `family-create`: requestId/reason, displayName, internalNames, sourceIdentity ของ Google Fonts; ใช้ family เดิมเมื่อพบแล้ว |
| 2 | `import`: files/licenseFiles เป็นรายการ clientKey/path บน host, sourceEvidence ผูก file hash/metadata hash/ต้นทาง/เวลารับ/น้ำหนักต้นทาง/license keys; client คำนวณ hash/ขนาดและส่งไฟล์ |
| 3 | `import-inspect`: id ของ import, requestId/reason/expectedRevision; ใช้ asset และ sourceEvidence IDs จากผลตรวจ ไม่เดาจากชื่อไฟล์ |
| 4 | `release-stage`: familyId/version/importId/languageScope/faceBindings พร้อม requestId/reason; แยก rawWeight, sourceWeight และ approvedWeight; บันทึก conflictResolution เมื่อขัดกัน |
| 5 | `review-submit`, `review-run`: ใช้ manifestDigest และ revision ปัจจุบัน; อ่าน review ID กับรายงานที่คืน และเปิด specimen PDF ทุกหน้าก่อนอนุมัติ |
| 6 | `review-approve`: review ID, manifestDigest, reportDigest, artifactHashes ครบทุก face และ revision ของ release; ต้องมี normal 400 และผ่าน license/hash/ภาษา/renderer checks |
| 7 | `activate`: ใช้ release ID และ revision ใหม่หลัง approve; การ render หรือสถานะ ready ยังไม่ทำให้เลือกใช้ได้ |

ทุก mutation ใช้ requestId/reason; action ที่แก้ release ใช้ expectedRevision
ของ release แม้ URL ชี้ review. `default-set` ใช้ revision ของ family.
retry หลังผลไม่ชัดใช้ requestId และเนื้อหาเดิม แล้ว `show` อ่านสถานะปัจจุบัน;
ไม่สร้าง request ใหม่เพื่อข้าม conflict. รูปแบบ field ดู
[input types](../src/fonts/types.ts), [CLI client](../src/fonts/client.ts) และ
[lifecycle contract](../src/fonts/lifecycle.ts). คำสั่งอื่นได้แก่ `release-edit`,
`review-withdraw`, `retire`, `reactivation-review`, `default-set`, `release-delete`.

| สถานะ | สิ่งที่ทำได้ |
| --- | --- |
| preparing / needs_changes | แก้ชุดเตรียมและส่งตรวจใหม่ ยังเลือกในเอกสารไม่ได้ |
| in_review | รันและตรวจหลักฐาน; ต้อง withdraw ก่อนแก้ชุด ไม่อนุมัติรายงานเก่า |
| ready | ตรวจผ่านและอนุมัติแล้ว รอ activate |
| active | เลือกใหม่ได้ ตั้งเป็น default ของ family ได้อย่างชัดเจน |
| retired | หยุดเลือกใหม่; เอกสารเดิมและสำเนาที่ server ยืนยันสิทธิ์สืบทอดใช้ต่อได้ |

การ retire default ต้องระบุ active replacement ใน family เดียวกัน หรือ
`clearDefault=true` พร้อม expectedFamilyRevision. การเปิด retired กลับใช้ review
ชุดเดิมที่ตรึงไว้ใหม่ก่อน activate; การลบมีได้เฉพาะ preparing ที่ไม่เคย active
และไม่มี review/reference history ตามกฎ Service ไม่ใช่ลบไฟล์/ประวัติ audit เอง.

## 8. เลือกฟอนต์ ตรวจ draft และสร้าง PDF

เลือก release/weight/style ที่มีจริงจาก `GET /authoring/fonts`; หน้าอ่าน authoring
ใช้ Bearer authoring token. ไม่เลือกตามชื่อ family ลอย ๆ หรือรุ่นล่าสุดอัตโนมัติ.
Schema 2 ใช้ `font:{kind:'library',releaseId,weight,style}` ตามคู่มือ Core.
default ที่เปลี่ยนภายหลังไม่เปลี่ยนเอกสาร และไม่มี fallback/ตัวหนาหรือตัวเอียงจำลอง.

| ผล readiness | การจัดการ |
| --- | --- |
| ready | ผ่านเฉพาะ checkedScope ที่รายงาน; ต้องตรวจ actual_input ก่อนส่งงานจริง |
| blocked | บันทึก draft ที่โครงสร้างถูกต้องค้างได้ แต่แก้ release/face/glyph/สิทธิ์ก่อนสร้าง PDF |
| incomplete | ยังตรวจไม่ครบ อ่าน issues และตรวจใหม่ ไม่ถือว่าพร้อมออก PDF |

save/get/validate คืน `fontReadiness` แยกจาก revision. ปัญหาโครงสร้างฟอนต์ผิด,
ownership, stale revision หรือ idempotency conflict ปฏิเสธการบันทึกตามเดิม.
`checkedScope:styles` ไม่ยืนยันอักษรทั้งหมดที่เกิดจากข้อมูลจริง; ส่ง expectedRevision
และ sampleRequest ไป `POST /authoring/drafts/:id/font-readiness` เพื่ออ่าน actual_input.
ตัวอย่าง code: FONT_NOT_SELECTED, FONT_FACE_UNAVAILABLE, FONT_GLYPH_MISSING,
FONT_RELEASE_NOT_ACTIVE และ FONT_REFERENCE_NOT_RETAINED. ดู path และข้อมูลอักษร
ที่รายงานก่อนแก้ ไม่เปลี่ยนไปใช้ฟอนต์อื่นเงียบ ๆ.

clone ผ่าน `POST /authoring/drafts/:id/clone` ด้วย sourceRevision/name/docKey/
idempotencyKey; สิทธิ์ retired มาจาก revision ที่ server เก็บ ไม่ใช่ client แนบเอง.
FlowDocMake ใช้ `get_font_catalog`, `get_draft_font_readiness`, `clone_template_draft`;
ไม่มีคำสั่ง admin ในช่องทางนี้. ใช้ชุด client ที่เข้าคู่กับ Service/Core ปัจจุบัน.
ชุดส่งมอบนี้ใช้ FlowDocMake 0.3.0 ซึ่งตรึง checksum ของ Core tarball ใน
`vendor/manifest.json`; client 0.2.0 ตรึงแพ็กเกจก่อนปรับคู่มือและใช้แทนกันไม่ได้.
job ตรึงฟอนต์/ไฟล์/license ที่รับไว้ แม้เปลี่ยน default หรือ retire ระหว่างรอ;
ไฟล์หายหรือ hash ไม่ตรงต้องแก้ storage ไม่ข้ามการตรวจ. Sarabun schema 1 ยังใช้
ไฟล์ชุดเดิม; ไม่แก้เอกสารเดิมให้กลายเป็น schema 2 เพื่อให้ผ่าน.

### 8.1 ตัวช่วยความสูงฟอนต์: วัดและเก็บผล (development candidate หลัง 0.4.0)

ส่วนนี้อธิบายโค้ดช่วง 1 ที่ยังไม่ออก tag/ติดตั้ง; ไม่ใช่คำสั่งของ release 0.4.0 เดิม.
ข้อตกลงร่วมอยู่ Project Control
`docs/domains/flowdoc-font-height-adjustment-design-plan-2026-10-16.md` ข้อ 7.
ชุดพัฒนาปัจจุบันตรึง Core `0.6.2` และใช้ constant วิธีวัดจากแพ็กเกจจริง.
Core export `calculateFontHeightAdjustment` เป็น pure API รับ pt และ metric ต้นทาง/ปลายทาง
แล้วคืน pt ที่ปัด half-up หกตำแหน่ง หรือ error; ไม่เขียน draft และไม่เปลี่ยน renderer.
เครื่องมือ propose/confirm ของช่วง 3 มีแล้วตามข้อ 8.2; ต้องยืนยันก่อนเปลี่ยน pt.

ใช้ `node dist/fonts/cli.js <command> --request <file.json>` กับ FONT_ADMIN_BASE_URL/
FONT_ADMIN_TOKEN เดิม. Author token เรียก API เหล่านี้ไม่ได้; actor มาจาก auth.

| command | JSON เพิ่มจาก requestId/reason | ผล |
| --- | --- | --- |
| height-measure | id=releaseId, expectedRevision=release revision, manifestDigest | วัด Regular 400 จริงและคืน profile; request ซ้ำได้ผลเดิม |
| height-approve / height-revoke | id=profileId, expectedRevision=release revision, profileDigest | เพิ่มประวัติยืนยัน/ถอนผลวัด ไม่เปลี่ยนสถานะ release |
| height-assign | id=releaseId, expectedRevision=assignment revision (ครั้งแรก 0), profileId, profileDigest | ตั้งผลวัดที่อนุมัติเป็น current pointer ด้วย CAS |
| height-show | id=profileId เท่านั้น | อ่าน profile/hash/ผลวัดและ reviewStatus |

ผลวัดใช้ method `thai-bo-baseline-top-v1`: baseline ถึงยอดเส้นโค้งจริงของ บ,
unhinted รวม composite. topDesign เก็บ decimal string; ไม่รวมสระ/วรรณยุกต์.
ผลวัดแยกจาก immutable asset metadata และ release manifest; การอ่าน metadata ปกติ
ยังคืน shape เดิมเพื่อให้ review/re-activation ของฟอนต์ที่เก็บไว้แล้วทำงานต่อได้.
ไม่มี บ/Regular คืน unavailable diagnostic ที่อนุมัติไม่ได้ ไม่ใช่ font readiness blocker ใหม่.
reviewStatus ที่อ่านได้เป็นประวัติ review ไม่ใช่การรับรองไฟล์/manifest ปัจจุบัน;
การ assign ตรวจ binding/hash และประวัติล่าสุดซ้ำ. active/retired เดิมแนบผลวัดได้.

custom family ใช้ sourceIdentity `{provider:'custom',providerFamilyKey:'thsarabunnew'}`.
custom sourceEvidence ต้องมี providerFamilyKey เดียวกัน พร้อม provenance
`{sourceName,sourceVersion,obtainedFrom,rightsNote}`; metadataHash เป็น SHA-256 ของ
canonical JSON (sort keys) ของ provenance, fileHashBinding เป็น SHA-256 ของ TTF จริง.
locator ใช้ HTTPS ที่มาจริงหรือ `urn:flowdoc:custom:thsarabunnew`; ไม่ใส่พาธหรือ credentials.
แนบ license text UTF-8 ที่ถูกต้องผ่าน licenseFiles/licenseClientKeys เหมือนเดิม;
TH Sarabun New ใช้ข้อความ license ของตัวเอง ไม่ใช้ OFL ของ Google แทน.
sourceWeight ไม่ทราบใช้ null แล้วบันทึก conflictResolution ของ approvedWeight ตามกฎเดิม.
dedup bytes ไม่ลบที่มา/ใบอนุญาตของแต่ละ import; ไม่เปิด custom upload ให้ผู้เขียนทั่วไป.

## 9. เตรียมอัปเกรด สำรอง และตรวจหลังติดตั้ง

ส่วนนี้เป็นคู่มือปฏิบัติ ไม่ใช่คำสั่งให้ deploy ทันที. ก่อนอัปเกรดระบบที่มีข้อมูล:

1. จด image ID/คู่ Service-Core, vendor checksum, source commit, env/Compose และ
   migrations ที่ใช้อยู่. สำรอง config/credentials แยกจากหลักฐานที่แชร์.
2. หยุดรับงานใหม่ รอ queued/running ที่ต้องรักษาให้จบ แล้ว `docker @dc stop api`.
   สำรอง DB และ staging/fonts/รูป/PDF ที่ยังต้องใช้ในจุดที่สอดคล้องกัน.
3. เก็บ dump เป็นไฟล์ใน container แล้ว `docker cp` ออกมา เพื่อไม่ให้ PowerShell
   แปลงไบต์ dump ผ่าน text pipe; ตัวอย่างสำหรับ project ทดลองที่หยุด API แล้ว:

```powershell
$backupDir = Join-Path (Get-Location) ('artifacts/backup-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $backupDir | Out-Null
$dbContainer = (docker @dc ps -q db).Trim()
if (!$dbContainer) { throw 'ไม่พบ DB container' }
docker @dc exec -T db pg_dump -U flowdoc -d flowdoc -Fc -f /tmp/flowdoc-before-upgrade.dump
if ($LASTEXITCODE -ne 0) { throw 'สำรอง DB ไม่สำเร็จ' }
docker cp "${dbContainer}:/tmp/flowdoc-before-upgrade.dump" (Join-Path $backupDir 'database.dump')
docker @dc cp api:/app/staging (Join-Path $backupDir 'staging')
docker @dc cp api:/app/output (Join-Path $backupDir 'output')
Get-FileHash (Join-Path $backupDir 'database.dump') -Algorithm SHA256
```

4. ตรวจว่าแต่ละคำสั่งสำเร็จ ตรวจ hashes และทดลอง restore dump/ไฟล์ใน DB กับ volumes
   แยกก่อนใช้เป็นแผนกู้คืน. ไม่ทดลอง restore ทับข้อมูลจริง และไม่ใช้ `down -v`.
5. ใช้ image ชุดใหม่ที่ตรึงไว้ รัน CLI `migrate` ให้ครบถึง026 แล้วเปิด API. ไม่ย้อน SQL
   migration หรือแก้ checksum ถ้าล้มเหลว; วิเคราะห์และกู้คืนเป็นชุด DB/files/config/
   image ที่เข้าคู่กันจากสำรองที่ตรวจแล้ว แยกการอนุมัติก่อนกระทบข้อมูลจริง.
6. ตรวจ `/health`, คู่รุ่นจริง, admin/authoring permissions, catalog/readiness และ
   เปิด draft เดิมโดยไม่เปลี่ยน revision/fingerprint. ทดลอง PDF ด้วย draft ใหม่
   ให้ครอบคลุมหลาย family/faces, default เปลี่ยน, retired เดิม/clone และ Sarabun.
   บันทึก PDF ตรวจทุกหน้า/ข้อความ/embedded fonts; รูป upload เก่าหมดอายุให้รับรูปใหม่
   ไม่แก้สิทธิ์ฟอนต์เพื่อข้าม UPLOAD_GONE. restart แล้วตรวจ draft/catalog คงอยู่.

ผลตรวจเก่าใช้ซ้ำเฉพาะตัวโค้ด/dependencies/config/environment ที่ยังตรงกับหลักฐาน.
คำสั่งตรวจแยกจากข้อมูลจริง: `npm run check:database`, `npm run check:fonts`,
`node scripts/checkFontLifecycle.mjs`, `node scripts/checkFontTools.mjs`;
ตั้ง FONT_FIXTURE_DIR และ FLOWDOCMAKE_PROJECT_ROOT ตาม README เมื่อเกี่ยวข้อง.
tests บน host ต้องระบุชุดปัจจุบันและ DB ทดสอบแยก ไม่กวาด artifacts ที่มี tests เก่า.
เก็บผล FAIL/skipped และข้อจำกัดตามจริง; คำสั่งในคู่มือนี้ไม่ได้รับรองว่าการ deploy
ครั้งใหม่ผ่านแล้ว. ก่อน tag/release ใช้ [ลำดับตรวจการออกรุ่น](../../flowdoc-project-control/docs/domains/flowdoc-export-working-release-rules-draft-2026-10-09.md).

ข้อจำกัดจากหลักฐานติดตั้งทดสอบที่บันทึกไว้ก่อนเตรียมคู่มือนี้: native MCP connection
ของแชตเดิมเคยค้าง configuration แม้ fresh launcher/file-client ผ่าน; ต้องตรวจ
connection ที่จะใช้จริงอีกครั้ง. การ preview เอกสารเดิมที่รูปชั่วคราวหมดอายุเคยได้
UPLOAD_GONE จึงยังไม่ใช่หลักฐาน same-revision PDF ครบทุกเอกสารเดิม.
ชุดตรวจ CLI เดิม `tests/checkCurrentCli.mjs` เคยคาดให้รับ draft ที่ลบตัวแปรซึ่ง
ยังถูกใช้อยู่ จึงได้ INVALID_DATA `invalid section document` ตั้งแต่ save.
ตัวตรวจปัจจุบันตรวจการปฏิเสธ save และยืนยันว่า draft เดิมไม่เปลี่ยน ก่อนแก้ข้อมูล
ให้ถูกต้องแล้วออกแม่แบบรุ่นถัดไป; ใช้ผลตรวจของชุดส่งมอบยืนยัน ไม่แก้ validation
ของผลิตภัณฑ์เพื่อให้ตัวทดสอบเก่าผ่าน.
ใช้ผลล่าสุดของ candidate ที่จะออกรุ่นตัดสินตามเกณฑ์รับงาน ไม่ขยายผลจากการตรวจเอกสาร.

### 8.2 ขอเสนอและยืนยันขนาด (Service0.5.0/Core0.5.0)

POST `/authoring/drafts/:id/font-height-adjustments` รับ expectedRevision/styleId/
targetFont/idempotencyKey. ใช้ credential เจ้าของ; metric และ pt อ่านจาก draft กับ
profile ที่ผู้ดูแลตรวจแล้วเท่านั้น. คืน proposedFontSizePt และ layoutCheck=not_checked;
ยังไม่เปลี่ยน draft. ยกเลิกได้โดยไม่ confirm.
POST `/authoring/drafts/:id/font-height-adjustments/:proposalId/confirm` รับเพียง
expectedRevision/idempotencyKey หลังเจ้าของเลือกใช้; บันทึก font+pt ใน transaction เดียว
ผ่าน write/reference/audit เดียวกับ save และคง lineHeightPt. Shared style มีผลต่อทุก node
ที่อ้าง style นั้น. ต้องตรวจ readiness และ preview ต่อ; save ไม่รับรอง layout.

ข้อเสนออายุ 15 นาที. TTL/revision/fingerprint/profile/assignment/review เปลี่ยนให้ขอใหม่;
retry key/body เดิมคืนผลเดิม ไม่เพิ่ม revision หรือยืดอายุ. key เดิมต่าง body เป็น conflict.
active หรือ retired exact tuple ที่ draft retained เท่านั้น. ไม่มี profile หรือ schema1
Sarabun คืน unavailable และยังใช้ ordinary pt/save/preview/clone ตามเดิม ไม่ migrate เอง.
Catalog heightProfile เป็นข้อมูล review เบื้องต้น; propose/confirm ตรวจ binding/files/สิทธิ์ซ้ำ.
Migration 020 เพิ่มตารางข้อเสนอเท่านั้น; ไม่แก้ schema1 definitions หรือ migration เดิม.
ใช้ฐานทดสอบแยกก่อน upgrade; รุ่นนี้ยังไม่อนุญาต install/deploy จากผลตรวจ development.

### 8.3 เตรียมส่งมอบตัวช่วยความสูงและการกู้คืน

ชุดส่งมอบใช้ Service `0.5.0` / Core `0.5.0` กับ FlowDocMake
`0.3.0` และ Core SHA256 ใน vendor/manifest.json.
ตัวตน release ต้องตรวจ tag/snapshot ของแต่ละส่วน; การติดตั้งจริงต้องได้รับอนุญาตแยก.
Core schema/renderer เดิมไม่เปลี่ยน; helper ต้องยืนยันก่อนบันทึกและตรวจ PDF ทุกครั้ง.
IBM Plex Sans Thai, Pridi, Noto Sans Thai Looped และ Noto Serif Thai ชุดที่ได้รับ
ไม่มี italic; ห้ามนับเป็นผลผ่านของ italic หรือสร้างตัวเอียงแทน.

ก่อน upgrade หลังได้รับอนุญาต: หยุดรับงาน/รอ job จบ สำรอง PostgreSQL แบบ custom dump
และ staging/font library รวม licenses, output/temp ที่ต้องรักษา พร้อม config/secret
แยกไว้ในที่ปลอดภัย รวม TASK_STORAGE_DIR และ task credentials ถ้าเปิดใช้งาน.
ใช้ image/source/Core hash ที่ตรึง สั่ง migrate ไปถึง 024;
ห้ามแก้ bytes ของ 001–024. ตรวจ replay ไม่ apply ซ้ำ, admin/author แยก credential,
เปิด draft เดิม, catalog/default/retired, helper และ preview/download ก่อนเปิดงาน.
Profile/assignment/review และ proposals/receipts ต้องอยู่ใน dump เดียวกัน.

กู้คืน: หยุด candidate, ใช้ image ที่ตรง backup, คืน DB และไฟล์เป็นชุดเดียวในฐาน/volume
แยกก่อน ตรวจ ready/version/hash, draft revision/fingerprint, profile/receipt และ preview.
ข้อเสนอที่หมดอายุไม่ถูกต่ออายุหรือ apply เอง; retry ที่สำเร็จแล้วต้องได้ receipt เดิม.
อย่าเริ่ม binary เก่ากับ schema ใหม่หรือคืน DB โดยไม่มีไฟล์ฟอนต์ที่ตรง hash.
ช่วง 4 ทดสอบ dump+files restore ในฐานแยกและตรวจ PDF เทียบไบต์แล้ว; การติดตั้งกับ
ข้อมูลจริงและการย้าย stable version/tag ยังต้องผ่านกฎ release และคำอนุญาตรอบนั้น.

ตรวจซ้ำแบบจำกัดขอบเขตใช้ `tests/checkFontHeightDelivery.mjs` กับ config ของฐาน
ทดสอบที่ระบุ container ชัดเจน และ `tests/checkFontHeightPdf.py <state.json>`.
ต้องเตรียม dependencies ตาม runtime/fontTools และ PDF tools; ไม่ใช่เครื่องมือนำเข้าฐานจริง.
ผลอัตโนมัติแยกจาก visual review ทุกหน้า; ดูหลักฐานรอบที่ Project Control ระบุ.

## Format sizing development candidate

This candidate accepts model20 Format `sizing` (auto/fixed), with independent
fixed maximum heights per Area entry at Section flow roots. Each call reserves
min(declared height, current body remainder), including short/empty content.
Positive space shows fitting whole units; only zero space omits the frame.
Fixed never moves/retries omitted content. Definitions, clones and saved
job snapshots retain sizing. `GET /authoring/contract` advertises `formatSizing`
v2 (diagnosticsVersion1); Area contract entries include explicitly selected sizing only. Partial PDFs
remain succeeded with structured FORMAT_* warnings. Status and stored warnings
retain diagnostics even if a later visible link/TOC to omitted content makes
the job fail (`LAYOUT_FAILED`, reason `omitted-destination`). Input data remains
complete and omission warnings are distinct from skipped input indices.
No migration or Area/request sizing field is introduced. Existing backup,
restore and installation steps still apply; this candidate is not installed.

### Streamed document task API (Service0.5.0 / Core0.5.0)

Enable only with the trusted `TASK_CREDENTIALS_FILE` mapping described in README.
Base Compose keeps tasks disabled. After separately authorized backup/upgrade,
add an operator-owned Compose override for api environment:
`TASK_CREDENTIALS_FILE: /run/secrets/task-credentials.json` and
`TASK_STORAGE_DIR: /app/staging/tasks`; mount the protected credential JSON file
read-only at that first path. The existing staging volume retains task sources
until their original expiry. A minimal credential entry has token (at least32
characters), ownerKey, principalId, docKeys array and taskRead boolean; supply
trusted server identities, never caller-claimed identities. Do not commit secrets.
Use the same override file for migration/start/stop. Check actual Init=true,
Service/Core versions and archive SHA, migrations through 065, authenticated
feedback/PDF/hash/closing boundary, denied-owner lookup and interruption cleanup
in an isolated instance before enabling real requests. Backup task storage and
credentials consistently with the DB. Roll back using a matching DB/files/image
backup in a separate instance; do not run an older binary against migrated data.

For the checked queue profile, that operator-owned override also sets the API's
hard memory limit and CPU budget (the base Compose does not set these):

```yaml
services:
  api:
    mem_limit: 1g
    memswap_limit: 1g
    cpus: 2.0
```

Keep the credential and task-storage settings above in the same override. The
queue requires readable Linux cgroup v2 counters and exactly 1 GiB `memory.max`;
without that checked profile, do not assume queue capability is available.
The trial pool remains 1.5 GB with a 256-MiB free-disk floor; 10 GB is deferred.

### Opt-in experimental 6-GiB / 2-CPU profile

The default above remains the 1-GiB profile. A derived experimental candidate
can explicitly select `TASK_QUEUE_PROFILE=6g-2cpu` and
`TASK_QUEUE_MAX_OUTSTANDING=20` and `TASK_QUEUE_MAX_PROCESSING=3` (the initial adaptive comparison).
Set both `mem_limit` and `memswap_limit` to `6g`, and `cpus` to `2.0` in an
isolated operator override. The explicit profile requires exactly 6 GiB of
Linux cgroup v2 `memory.max` and a finite two-CPU `cpu.max` quota; it fails
startup if those checks or the initial memory reading fail. An unknown profile
or a queue size above the selected profile's ceiling is rejected.
Queue capacity is adjustable: a positive integer is accepted up to the ceiling derived from the existing disk pool divided by its initial reservation (currently 178). This is a configuration guard, not a capacity certification. Actual disk/workspace reservation checks still apply. The 1-GiB default retains its previous ceiling.
It requires task credentials. Its selected ceiling also governs legacy and
authoring job admission into the shared queue; leave `JOB_MAX_OUTSTANDING`
unset or set it to the same value. Conflicting explicit ceilings fail startup.

Use `Task-Mode: queue-v1` for this comparison. The shared governor still grants
at most two intake pipelines and two senders, with an adaptive render ceiling. Outstanding
capacity includes both running and waiting tasks, and is transactionally
shared with legacy generation jobs. The new policy is recorded as
`task-v1-queue-6g-2cpu-trial-3`; authenticated queue capability advertises `maxProcessing` as a ceiling, includes `adaptiveProcessing`, and adds a
`resourceProfile` object with the actual configured memory thresholds.

The adaptive render target starts at one. With queued demand, five low-CPU
samples (below 75% of the configured two-CPU quota) and low parent-loop lag
permit one additional worker, with at least two seconds between adjustments.
The initial ceiling is three. Sustained CPU use at or above 90% reduces a target
above the quota baseline to two; expected saturation with two workers does not
by itself force it down to one. Sustained parent-loop lag of 150 ms or memory
pressure reduces future dispatch to one. A lower target never cancels already
running work; existing emergency-memory and unavailable/stale-metric stops still
apply. CPU telemetry is required and shares the existing bounded freshness check.

`TASK_QUEUE_MAX_PROCESSING` is an adjustable ceiling, not a promise to keep that
many workers running. Its upper configuration guard is derived from the existing
memory credits after intake/sender/base reservations (currently 13 on this
profile); higher settings still require new workload verification. Read-cache,
field-index and record-reuse pools keep their existing fixed bounds and fallback.
The adaptive target, CPU fraction and reason appear on the existing internal
queue diagnostics channel. This changes concurrency within the existing VM;
it does not create VMs, resize CPU/RAM or add a new scaling service.

A separate bounded comparison may select `TASK_QUEUE_PROFILE=4g-2cpu` with
`mem_limit` and `memswap_limit` both `4g` and `cpus: 2.0`. It retains queue20,
adaptive1..3 processing, two intakes/senders, the same CPU feedback and timers.
It requires exactly4GiB of cgroup memory and records
`task-v1-queue-4g-2cpu-trial-1`. Admission/pressure/resume/emergency thresholds
are3072/3328/2816/3584MiB; its resource-derived processing configuration guard
is8. This is an experimental setting requiring its own workload verification,
not certification for8workers. The6GiB and default1GiB profiles are unchanged.

For new `queue-v1` tasks in this explicit profile, input silence is 180 seconds.
The silence clock runs only while awaiting upstream data; owned storage writes,
quota transactions, payload inspection and downstream backpressure do not consume
that inactivity budget. The complete receive phase still has its separate
30-minute ceiling. Waiting for an intake or render slot does not spend the render
budget. Absolute three-hour task expiry, disconnect cancellation, resource-pressure
stops, per-document bounds and send deadlines are unchanged.

Rendering has a five-minute budget starting when the worker claims the queued
job. An operator may explicitly select `TASK_QUEUE_PROCESS_TIMEOUT_MS=600000`
for a ten-minute heavy-document trial, or `300000` for the default five minutes.
Other values, or this setting outside the explicit 6-GiB profile, fail startup.
Existing persisted `trial-1`/`trial-2` tasks retain their saved budgets and remain readable;
the default 1-GiB profile and legacy non-queue tasks keep their prior behavior.
The revised budgets alone do not establish that queue 20 is safe: repeat the real
SRS/UAT input comparison and retain any receiving failures before selecting it.

The container governor admits new work below 4608 MiB, pauses new grants at
4992 MiB, resumes after ten readings at or below 4224 MiB, and requests a
worker stop after three readings at or above 5376 MiB. Existing metric
freshness and process-group reaping requirements remain in force. Queue-v1
tasks record the matching global memory guard bounds; legacy non-queue tasks
keep their previous per-task bounds. Payload, image, output-size and disk-pool
limits are unchanged. The profile alone does not promise a higher throughput.

These are candidate configuration and verification instructions, not a claim
that a new version was released or installed over the primary runtime. Compare
queue 10 and 20 with measured small, medium, large and image-bearing workloads
in separate databases/containers/volumes before selecting a production ceiling.
No migration after 024 is added by this queue update. Before enabling real traffic,
check the authenticated queue capability, nine accepted requests versus the configured adaptive worker ceiling, cancellation and cleanup in an isolated instance. This is an
operator checklist for a future authorized installation, not a claim it ran here.

Send `Authorization: Bearer <configured-task-token>`, `Doc-Key: <authorized-key>`,
`Content-Type: multipart/form-data; boundary=<request-boundary>` and optionally
`Accept: multipart/mixed`. The first part is `payload` with application/json:
`{"data":{},"sections":[{"sectionKey":"<saved-key>","instanceKey":"first","data":{...}}]}` for model20.
Repeated definitions need distinct instanceKey; an empty assembly is refused. Root docKey/taskId are not generation selectors.

An image value is `{"image":{"upload":true}}`, optionally with assetKey. A matching
binary part name is the original JSON Pointer ending at that image object. A keyed
reference `{"assetKey":"seal"}` can reuse a definition only in the same Section,
including definitions in that Section's assets array. Never send local paths in data.
No declared-size header, opening request, polling loop or error-level mode is needed.

Read multipart JSON feedback incrementally, then save the final exact-length PDF
and verify its SHA256 and closing boundary. HTTP200 or artifact metadata alone is
not success. If an error closes without a PDF, retain taskId for optional lookup.
If disconnected, the worker stops safely; only received originals remain until the
original expiresAt. A later JSON POST to the same route contains only taskId and
optional findings pagination; it returns status, never a PDF or new child job.

Queue addition in the prepared 0.5.0 candidate (not yet tagged or installed): only when the
authenticated contract advertises `documents.queue.mode: queue-v1`, a multipart
generation request may add `Task-Mode: queue-v1`. Upload the complete body while
reading early feedback; do not stop uploading on HTTP200. Ten outstanding tasks
include active work; intake/normalization, document processing and sending each
have separate ceilings of two, subject to RAM credits and disk reservations.
The checked trial is Linux cgroup / 1 GiB hard RAM with 2 CPU; unavailable/stale
metrics stop grants and affected work safely. Waiting does not extend the original
three-hour expiry. Without the selector, old clients retain their existing mode.
See README's queue addition for scope; deploy still requires separate approval.

## DOCX candidate ในพื้นที่แยก (I5/I6)

ส่วนนี้เป็นคู่มือเฉพาะ Service development candidate ภายใต้แผน DOCX ใน Project
Control ไม่ใช่คำสั่งติดตั้ง release. ใช้ Core archive/hash ใน vendor/manifest.json
และ migration029 ของ candidate ที่ตรงกัน; สำรองฐานข้อมูลและไฟล์ทรัพยากรแยกก่อนการทดลอง.
`POST /documents` รับ `Output-Format: DOCX` ทั้งโหมดปกติและ `Task-Mode: queue-v1`.
ถ้าไม่ส่ง Output-Format หรือส่ง PDF จะสร้าง PDF ตามเดิม. ข้อมูลธุรกิจและ template
เหมือนกัน; ระบบตรึง format กับงานและส่ง MIME/นามสกุลตรงชนิดจริง ไม่มี PDF fallback.
DOCX มี pageCount:null และต้องอัปเดตฟิลด์/สารบัญใน Word; ห้ามอนุมานว่าตรวจ Word แล้ว
จากการสร้างไฟล์สำเร็จ. ตัวเขียนเก็บข้อมูลระหว่างสร้างและจำกัดไฟล์32MiB.
บางความสัมพันธ์ข้อความ/ภาพที่เกินกรอบยังเป็นข้อจำกัดชัดเจน. Candidate ที่ตรึง
`flowdoc-core-0.6.2-20fd3b9.tgz` รองรับภาพใน body ที่ระบบตรวจว่า
ใช้ไม่ได้แล้ว: บันทึก diagnostics ก่อนส่งตำแหน่งภาพให้ Core ผ่านสัญญา
`docx-image-omissions/1` แล้วสร้าง DOCX ที่ส่งสำเร็จแต่ completeness เป็น partial.
คงกรอบภาพเดิม ข้อความและภาพตำแหน่งอื่น ไม่มีภาพสมมติหรือ PDF fallback.
ไม่มี HTTP field ให้ client เลือกละภาพเอง; ตำแหน่งที่ไม่รองรับยังปฏิเสธตามเดิม.
การเรียก Core โดยไม่ระบุสัญญานี้ยังเข้มงวดเหมือนเดิม. Startup ปฏิเสธ Core
ที่ไม่มี capability ตรงรุ่นก่อนเปิด DB pool/listener. ตรวจชื่อ archive/hash ใน
manifest และ lockfile ให้ตรงกัน ใช้ migration ถึง 065 กับสาขาพัฒนา.
เครื่องมือ FlowDocMake task เดิมอ่านผล PDF; ยังไม่เพิ่ม DOCX UX ให้เครื่องมือนั้น.
หลังเริ่ม candidate ให้ตรวจ health, authoring contract, Core archive checksum
และส่งเอกสารเล็กทั้งสองชนิดก่อนใช้งานเพิ่มเติม. ตรวจ Word ของเอกสารเล็กสี่ไฟล์แล้ว;
รอบ0.5.0 ชุด Service รวมผ่าน581กรณี ไม่มีล้ม รวม I6ครบ18กรณี ภายใต้1GiB
และ init. อีก5กรณีฟอนต์เฉพาะสภาพแวดล้อมไม่ได้รัน ไม่รวมเป็น PASS; รายละเอียด
และข้อจำกัดอยู่ใน Project Control. ไม่รับรอง Word fidelity ของเอกสารทุกชนิด.
การรันทดสอบ candidate ต้องเตรียม `I6_FONT_DIR` ที่มี Bai Jamjuree สี่หน้าและ OFL.txt,
`FLOWDOC_TASK_PROOF_DIR` ที่มีอยู่และเขียนได้, `STAGE5_PLUGIN_ROOT` และ
`FLOWDOCMAKE_PLUGIN_ROOT` ที่ชี้ candidate แยก พร้อม DATABASE_URL ของฐานทดลอง.
ใช้ container Linux ลิมิต1GiB ตามสัญญาคิว และขั้นตอนในหัวข้อ
Isolated I6 test prerequisites ของ README. ชุดทดสอบ18กรณีนี้ไม่ข้ามเมื่อขาดฟอนต์;
การเตรียมข้อมูลครบไม่ใช่ผล PASS ของชุดรวม. รัน container ด้วย --init และ
mount client0.2.7 เดิมที่ /legacy-plugin สำหรับกรณี compatibility; API ทดลองอื่น
ต้องใช้ฐานข้อมูลแยก เพราะ schema ไม่แยก advisory lock. Snapshot/tag และ deploy
ยังเป็นขั้นตอนแยกจาก candidate ที่ตรวจผ่าน.

### Candidate task recovery after container replacement

Runtime ownership was introduced in migration027; this model20-only candidate
requires migration 031 before task credentials can be enabled. It pins each new task to an immutable runtime UUID and persistent
storage UUID. Keep the entire task root, including its hidden identity/lock
files, on the same local Linux filesystem across container recreation. The
runtime requires working POSIX flock semantics; remote/distributed filesystem
ownership is not certified. Never delete or replace the lock/identity files to
force startup. Only one API may own a task root at a time.

Startup recovers guarded tasks only after acquiring PostgreSQL processor
leadership and exclusive proof that the previous runtime's task writers have
stopped. The Node parent, detached renderer and native Python helpers retain
writer locks; an independent guardian drains registered process groups after
parent loss. A delayed Python spawn must match the current storage runtime
before it executes. Interrupted tasks become failed (WORKER_INTERRUPTED), with
one terminal event and one usage revision; interrupted jobs are not rerendered.
Queue slots and unused storage reservations are returned. Sealed original
payloads/images remain charged until their original expiry, then cleanup
returns their remaining storage reservation.

Historical tasks without runtime/storage identity are not silently adopted.
Unproven foreign workers and mismatched storage identities keep their
reservations and quarantine intake. Health returns503 while intake cannot
accept work, including ownership loss or resource-governor unavailability.
Resolve historical ambiguous ownership with separately authorized operator
verification; this candidate supplies no forced takeover or live-data repair.
These are candidate-local behavior and prerequisites, not release or installation
acceptance.

### Candidate bounded native font preflight (F2)

The F2 candidate keeps actual-input font diagnostics before job acceptance.
Public `/jobs` and authoring preview/validate/font-readiness share one bounded
admission gate per server. Waiting requests do not acquire PostgreSQL connections
or start native helpers; the wait list is bounded by maxOutstanding and waiting
expires after120seconds. Disconnect removes a waiter or cancels its active native
check. Overload/resource unavailability returns503 (QUEUE_FULL or UNAVAILABLE);
retry the identical request after capacity returns.

Admission checks the shared outstanding count before native preflight; final
insertion still uses the existing transactional capacity reservation. Upload/job
and authoring receipt replays retain their original identities and do not create
new jobs when the durable queue is full. The early count is a rejection hint,
not a new reservation or a replacement for the final capacity check.

Only one actual-input native preflight starts at a time per server. A nonblocking
PostgreSQL transaction advisory permit60430407 also serializes these checks
across processes using that database. A preflight acquires a320-MiB worker credit
from the same governor as task and legacy rendering when that governor is
enabled. It releases the credit only after the native process group is confirmed
stopped. Without a supported shared governor, standalone callers still have the
bounded admission/DB permit but no shared memory-profile certification. Direct
callers joining a running task runtime must pass its shared FontPreflightGate;
actual-input gate.run requires a checked-out transaction client.

An unconfirmed stop retains the credit, refuses new admission, makes health503,
and rejects clean shutdown. Existing jobs may drain within remaining governor
credits; this is admission quarantine, not a whole-runtime kill. The F4 candidate described below separately aligns task font/quota lock order.
No release, installation, distributed-filesystem or4/6-GiB capacity claim follows
from these candidate-local controls.

### Candidate font/quota lock ordering (F4)

Task admission now follows the same sorted font-release → capacity/quota order
as public job and authoring preview admission. It reads the immutable task/version
pin to select font locks, then acquires quota and the task row and rechecks the
pin, current state, expiry, lease, normalization and renderer identity before
inserting any job. Font readiness is resolved after holding the font rows.
The existing five-second lock wait limit is set before waiting for fonts.

A task waiting for a font holds neither quota nor the task row, so expiry cleanup
can proceed. If expiry/state changes during that wait, the locked recheck rejects
admission; it does not create a job from the earlier state. Interrupted/expired
cleanup, retained originals, immutable snapshots and terminal usage rules remain
in force. No migration, automatic deadlock retry or queue-capacity expansion is
introduced. The controlled PostgreSQL tests exercise both first-lock orders for
public jobs and authoring previews; this fixes the demonstrated F4 cycle and is
not a claim that every possible database deadlock is impossible.

### Candidate delivery evidence and finalization (F3)

Task status values stay unchanged. Task success requires both transport finish
and durable terminal finalization. Generation, delivery and finalization are
separate observations: a task may be failed with FINALIZATION_FAILED even though
its complete artifact response finished. The client must not automatically
resubmit or resend based only on aggregate task status.

Authenticated lookup now reports delivery as pending, succeeded, failed or
unknown, plus deliveryEvidence:

| deliveryEvidence | Meaning |
| --- | --- |
| pending | No durable terminal outcome yet |
| transport_finished | Server observed the complete artifact response finish |
| transport_interrupted | Server observed interruption before finish |
| not_started | No artifact send was started |
| unknown_after_interruption | Recovery/history has no durable finish observation |

These observations do not prove that the client saved the file. Usage facts keep
the observed delivery/evidence separately from aggregate status. A failed final
success write preserves transport_finished when the fallback terminal record can
be saved. A lost COMMIT reply is reconciled against durable state before reporting
a failure, including the fallback transaction; immutable terminal facts are not
rewritten. If terminal persistence cannot be confirmed, execution reports
FINALIZATION_UNCONFIRMED, retains durable files/reservations for recovery, and
settles local ownership so shutdown cannot wait forever on a forgotten execution.

After process/container loss, a sending task without durable completion evidence
is unknown rather than guessed interrupted. Existing failed sending history with
no explicit evidence is also reported conservatively as unknown without rewriting
its usage. Existing succeeded rows remain succeeded. This adds lookup evidence
and error codes, not task statuses or a migration. Exact task lookup still cannot
rerender or redownload a consumed task artifact.

Legacy tasks without ownership identity remain fail-closed. A future operator
recovery needs separately authorized, consistent DB/storage backups, proof that
all old writers are stopped, and a restore/rehearsal in a disposable lab before
any repair of live rows. Do not backfill invented runtime IDs, clear foreign PIDs,
or force-release reservations merely to remove quarantine. This candidate does
not perform that live-data recovery, installation or release step.

### ห้องทดสอบแยกสำหรับ task lifecycle

`node scripts/auditLab.mjs prepare` เตรียม Compose และ credentials ใหม่ใต้
`artifacts/flowdoc-audit-<id>/` ของ checkout นี้ แล้วแสดง directory ที่ต้องใช้ต่อ.
เป็นเครื่องมือทดสอบเฉพาะ Service; ไม่ใช่การติดตั้งหรือรับรอง release.
ใช้คำสั่งต่อไปนี้โดยแทน `<lab-directory>` ด้วย directory ที่ prepare แสดง:

```text
node scripts/auditLab.mjs doctor <lab-directory>
node scripts/auditLab.mjs build <lab-directory>
node scripts/auditLab.mjs test <lab-directory>
node scripts/auditLab.mjs start <lab-directory> 1g
node scripts/auditLab.mjs status <lab-directory>
node scripts/auditLab.mjs stop <lab-directory>
```

เครื่องมือตรึง Docker context เป็น `desktop-linux` และบังคับ project, image,
database, volumes และ network ที่สร้างใหม่เฉพาะ lab. ไม่ publish host ports,
ไม่ mount source/data เดิม และไม่อ่าน `.env` ของระบบจริง. Credentials และ
connection strings ใน lab เป็นข้อมูลส่วนตัว ห้ามนำ artifacts ทั้ง directory
ไปเผยแพร่. `test` รันเฉพาะ lifecycle regression ที่ระบุใน script และหยุด
containers ของ lab หลังจบ; ไม่ใช่ผลผ่านของ Service suite รวม.
`start` เลือก `1g`, `4g` หรือ `6g` ได้ ครั้งละหนึ่ง API บน network ภายใน;
โปรไฟล์4/6GiB ต้องมี RAM เพียงพอและยังต้องพิสูจน์ workload จริง.
การสร้าง config หรือเริ่ม API ไม่ได้ยืนยัน recovery, resource accounting หรือ
lock-order scenarios. หาก source เปลี่ยนต้อง build ใหม่ก่อน test/start.
Network ใช้ subnet `10.253.254.0/28` ชัดเจน; ก่อนใช้ให้ตรวจ host routes ด้วย.
เครื่องมือปฏิเสธ Docker network ที่ทับกัน ไม่เลือก subnet อื่นหรือ prune อัตโนมัติ.
`stop` เก็บ volumes และผลตรวจไว้ ไม่ลบข้อมูลหรือหยุด containers นอก lab.
