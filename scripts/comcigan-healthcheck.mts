/**
 * 릴리스 전 컴시간 라이브 프로브 (4278 / Zoh3)
 * 실패 시 exit 1
 */
import { listComciganTeachers, searchComciganSchools } from "../electron/comcigan/direct.ts";
import { looksLikeComciganTeacherName } from "../electron/comcigan/nmsb-change.ts";
import { postComciText } from "../electron/comcigan/http.ts";
import { parseZoh3XorKeyFromServicePage } from "../electron/comcigan/zoh3-key.ts";
import { decodeServicePage } from "../electron/comcigan/service-page.ts";
import {
  COMCI_BASE_URL,
  getComciganSession,
} from "../electron/comcigan/routes.ts";
import { fetchText } from "../electron/comcigan/http.ts";

const decodedSt = decodeServicePage(await fetchText(`${COMCI_BASE_URL}/st`));
const zoh3 = parseZoh3XorKeyFromServicePage(decodedSt);
if (!zoh3?.length) {
  console.error("Zoh3 키를 /st 페이지에서 찾지 못했습니다.");
  process.exit(1);
}

const session = await getComciganSession();
if (session.protocol.version !== "4278") {
  console.warn(
    "warn: protocol version is",
    session.protocol.version,
    "(expected 4278 — 키 순서만 영향)",
  );
}

const schools = await searchComciganSchools("서울");
if (!schools.length) {
  console.error("학교 검색 결과가 없습니다 (Zoh3 복호화 실패 가능).");
  process.exit(1);
}

const prefix = session.protocol.timetablePrefix ?? "92796_";
const version = session.protocol.version ?? "4278";
let schoolCode = 0;
for (const row of schools) {
  const inner = `${prefix}${row.schoolCode}_0_1_${version}`;
  const body = Buffer.from(inner, "utf8").toString("base64");
  const text = await postComciText(
    `${COMCI_BASE_URL}/${session.routes.mainRoute}`,
    body,
    { requestToken: session.protocol.requestToken },
  );
  if (text.length > 20 && text.startsWith(`${version}:`)) {
    schoolCode = row.schoolCode;
    break;
  }
}

if (!schoolCode) {
  console.error("시간표가 있는 학교를 찾지 못했습니다.");
  process.exit(1);
}

const teachers = await listComciganTeachers(schoolCode);
const bad = teachers.filter((t) => !looksLikeComciganTeacherName(t.name));
if (bad.length > 0) {
  console.error("깨진 교사 이름:", bad.slice(0, 5));
  process.exit(1);
}
if (!teachers.length) {
  console.error("교사 목록이 비었습니다.");
  process.exit(1);
}

console.log(
  "ok: version",
  session.protocol.version,
  "school",
  schoolCode,
  "teachers",
  teachers.length,
  "sample",
  teachers[0]?.name,
);