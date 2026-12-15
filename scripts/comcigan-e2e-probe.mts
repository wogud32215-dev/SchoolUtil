import {
  fetchTeacherTimetableDirect,
  listComciganTeachers,
  searchComciganSchools,
} from "../electron/comcigan/direct.ts";

const schools = await searchComciganSchools("고등학교");
console.log("schools", schools.length, schools[0]);
let code = 0;
for (const row of schools) {
  const session = await import("../electron/comcigan/routes.ts").then((m) =>
    m.getComciganSession(),
  );
  const prefix = session.protocol.timetablePrefix ?? "92796_";
  const version = session.protocol.version ?? "4278";
  const inner = `${prefix}${row.schoolCode}_0_1_${version}`;
  const body = Buffer.from(inner, "utf8").toString("base64");
  const { postComciText } = await import("../electron/comcigan/http.ts");
  const { COMCI_BASE_URL } = await import("../electron/comcigan/routes.ts");
  const text = await postComciText(
    `${COMCI_BASE_URL}/${session.routes.mainRoute}`,
    body,
    { requestToken: session.protocol.requestToken },
  );
  if (text.length > 20 && (text.startsWith("4278:") || text.includes("RAT"))) {
    code = row.schoolCode;
    console.log("picked", row.schoolName, code);
    break;
  }
}
if (!code) {
  process.exitCode = 1;
  throw new Error("시간표가 있는 학교를 찾지 못했습니다.");
}
const teachers = await listComciganTeachers(code);
console.log("teachers", teachers.length, teachers.slice(0, 5));
if (!teachers[0]) {
  process.exitCode = 1;
  throw new Error("교사 목록 없음");
}

const pick = teachers[0];
const { timetable: tt } = await fetchTeacherTimetableDirect(
  code,
  pick.name,
  pick.index,
);
console.log(
  "timetable",
  tt.title,
  "periods",
  tt.periodCount,
  "changes",
  tt.comciganView?.changes?.length ?? 0,
);