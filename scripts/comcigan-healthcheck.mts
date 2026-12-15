/**
 * 릴리스 전 컴시간 라이브 프로브 — 필드 XOR 키·학교 검색·교사 목록
 */
import {
  buildTeacherTimetableGrid,
  countTeacherGridMismatches,
  fetchTimetableJson,
  listComciganTeachers,
  searchComciganSchools,
} from "../electron/comcigan/direct.ts";
import {
  parseFullTimetable,
  parseTeacherGridLessons,
  resolveTimetableDataCodes,
  teachersFromTimetableJson,
} from "../electron/comcigan/parse.ts";
import {
  looksLikeComciganTeacherName,
  qnmsbChange,
} from "../electron/comcigan/nmsb-change.ts";
import { postComciText } from "../electron/comcigan/http.ts";
import { parseFieldXorKeyFromServicePage } from "../electron/comcigan/zoh3-key.ts";
import { decodeServicePage } from "../electron/comcigan/service-page.ts";
import {
  COMCI_BASE_URL,
  getComciganSession,
} from "../electron/comcigan/routes.ts";
import { fetchText } from "../electron/comcigan/http.ts";

const decodedSt = decodeServicePage(await fetchText(`${COMCI_BASE_URL}/st`));
const fieldKey = parseFieldXorKeyFromServicePage(decodedSt);
if (!fieldKey?.length) {
  console.error("필드 XOR 키를 /st 페이지에서 찾지 못했습니다.");
  process.exit(1);
}

const session = await getComciganSession();
if (!session.protocol.fieldXorKey?.length) {
  console.error("세션 fieldXorKey가 비었습니다.");
  process.exit(1);
}

const schools = await searchComciganSchools("서울");
if (!schools.length) {
  console.error("학교 검색 결과가 없습니다 (필드 복호화 실패 가능).");
  process.exit(1);
}

const prefix = session.protocol.timetablePrefix ?? "34272_";
const version = session.protocol.version ?? "7111";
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

/**
 * 원 자료·일일 자료 판별과 교사 시간표 교차 검증.
 * 컴시간이 업데이트되면 가장 먼저 깨지는 부분이라 반드시 확인한다.
 */
async function verifyTimetable(code: number): Promise<void> {
  const { jsonText, routes, fieldDecode } = await fetchTimetableJson(code);
  const data = JSON.parse(jsonText) as Record<string, unknown>;
  const codes = resolveTimetableDataCodes(data, routes);
  if (!codes) {
    console.error(`[${code}] 자료 코드를 판별하지 못했습니다.`);
    process.exit(1);
  }
  const grades = Array.isArray(data["학급수"])
    ? (data["학급수"] as unknown[]).length - 1
    : -1;
  const gridKeys = Object.keys(data).filter((k) => {
    const v = data[k];
    return (
      /^[A-Z]{3}\d{3}$/.test(k) &&
      Array.isArray(v) &&
      v[0] === grades &&
      JSON.stringify(v).match(/[1-9]\d{3,}/) !== null
    );
  });
  if (gridKeys.length >= 2 && codes.originalCode === codes.dayCode) {
    console.error(
      `[${code}] 학급 자료가 ${gridKeys.length}개인데 원 자료와 일일 자료를 같은 것(${codes.dayCode})으로 판별했습니다.`,
    );
    process.exit(1);
  }
  const full = parseFullTimetable(jsonText, codes, fieldDecode);
  const teacherNames = teachersFromTimetableJson(
    jsonText,
    codes.teacherCode,
    fieldDecode,
  );
  const subjectList = data[codes.subjectCode];
  const garbled = Array.isArray(subjectList)
    ? subjectList
        .slice(1)
        .map((s) => qnmsbChange(s, fieldDecode))
        .filter((s) => s.includes("\uFFFD"))
    : [];
  if (garbled.length > 0) {
    console.error(`[${code}] 깨진 과목명 ${garbled.length}개:`, garbled.slice(0, 5));
    process.exit(1);
  }

  let checked = 0;
  let badTeachers = 0;
  let coTeaching = 0;
  for (let t = 1; t < teacherNames.length; t++) {
    const lessons = parseTeacherGridLessons(jsonText, codes, t, fieldDecode);
    if (!lessons) break;
    const mismatches = countTeacherGridMismatches(full, lessons);
    const merged = buildTeacherTimetableGrid(full, t, lessons).comciganView;
    const classOnly = buildTeacherTimetableGrid(full, t).comciganView;
    let missing = 0;
    lessons.forEach((day, d) =>
      day.forEach((lesson, p) => {
        if (!lesson) return;
        const has = (chips: typeof merged.chips) =>
          (chips[d]?.[p] ?? []).some(
            (c) => !c.vacated && c.classCode === lesson.classCode,
          );
        if (!has(merged.chips)) missing++;
        if (!has(classOnly.chips)) coTeaching++;
      }),
    );
    checked++;
    if (mismatches > 0 || missing > 0) {
      badTeachers++;
      console.error(
        `[${code}] 교사 #${t}: 학급 자료와 과목 불일치 ${mismatches}칸, 결과에서 빠진 수업 ${missing}칸`,
      );
    }
  }
  if (badTeachers > 0) {
    console.error(`[${code}] 교차 검증 실패: ${badTeachers}/${checked}명`);
    process.exit(1);
  }
  console.log(
    `[${code}] 원 자료 ${codes.originalCode} / 일일 자료 ${codes.dayCode} / 교사 시간표 ${codes.teacherGridCode ?? "없음"} — 교사 ${checked}명 일치 (협력수업 등 교사 시간표로만 보이는 수업 ${coTeaching}칸)`,
  );
}

await verifyTimetable(schoolCode);
for (const extra of process.argv.slice(2).map(Number).filter((n) => n > 0)) {
  await verifyTimetable(extra);
}

console.log(
  "ok: version",
  session.protocol.version,
  "fieldKey",
  fieldKey.toString("ascii"),
  "school",
  schoolCode,
  "teachers",
  teachers.length,
  "sample",
  teachers[0]?.name,
);