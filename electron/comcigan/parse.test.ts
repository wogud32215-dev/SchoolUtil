import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildTeacherTimetableGrid,
  countTeacherGridMismatches,
} from "./direct.ts";
import {
  parseFullTimetable,
  parseTeacherGridLessons,
  resolveTimetableDataCodes,
  splitClassLessonCode,
  splitTeacherLessonCode,
} from "./parse.ts";
import { parseDataCodes } from "./routes.ts";

/**
 * 2026-12 실제 응답 구조를 본뜬 합성 자료 (자료 코드 이름은 임의).
 * 교사: 1 김, 2 이, 3 박 / 과목: 1 국어, 2 수학, 3 영어, 4 과학, 5 체육
 * 학급 코드 = 과목×1000 + 교사, 교사 시간표 코드 = 과목×1000 + 학급번호
 */
const EMPTY_DAY = [3, 0, 0, 0];
const payload = {
  교사수: "3",
  학급수: [2, 2],
  요일별시수: [[], [0, 3, 3, 3, 3, 3, 0]],
  분리: 1000,
  변경알림: 1,
  ABC111: ["", "김*", "이*", "박*"],
  DEF222: [5, "국어", "수학", "영어", "과학", "체육"],
  TTT333: ["1(09:10)", "2(10:10)", "3(11:10)"],
  ORG444: [
    1,
    [
      2,
      [5, [3, 1001, 2002, 3003], EMPTY_DAY, EMPTY_DAY, EMPTY_DAY, EMPTY_DAY],
      [5, EMPTY_DAY, [3, 2002, 0, 0], [3, 5001, 0, 0], [3, 2002, 1001, 3003], EMPTY_DAY],
    ],
  ],
  DAY777: [
    1,
    [
      2,
      [5, [3, 1001, ">4001", ">2002"], EMPTY_DAY, EMPTY_DAY, EMPTY_DAY, EMPTY_DAY],
      [5, EMPTY_DAY, [3, 2002, 0, 0], [3, 5001, 0, 0], [2, 2002, 1001], EMPTY_DAY],
    ],
  ],
  RMS666: [1, [2, [5, [0], [0], [0], [0], [0]], [5, [0], [0], [0], [0], [0]]]],
  TCH555: [
    3,
    [5, [3, 1101, ">4101", 0], [1, 0], [1, 5102], [2, 0, 1102], [0]],
    [5, [3, 0, ">0", ">2101"], [1, 2102], [0], [0], [0]],
    [5, [3, 0, 0, ">0"], [0], [1, 5102], [3, 0, 0, ">0"], [0]],
  ],
};
const jsonText = JSON.stringify(payload);
const singleGridHint = {
  teacherCode: "ABC111",
  subjectCode: "DEF222",
  originalCode: "ORG444",
  dayCode: "ORG444",
};

describe("resolveTimetableDataCodes", () => {
  it("picks the marked daily grid even when the page hint says single grid", () => {
    const codes = resolveTimetableDataCodes(payload, singleGridHint);
    assert.deepEqual(codes, {
      teacherCode: "ABC111",
      subjectCode: "DEF222",
      originalCode: "ORG444",
      dayCode: "DAY777",
      teacherGridCode: "TCH555",
    });
  });

  it("does not confuse the subject list with the teacher list without a hint", () => {
    const codes = resolveTimetableDataCodes(payload);
    assert.equal(codes?.teacherCode, "ABC111");
    assert.equal(codes?.subjectCode, "DEF222");
    assert.equal(codes?.dayCode, "DAY777");
    assert.equal(codes?.originalCode, "ORG444");
  });

  it("swaps a reversed hint back using change markers", () => {
    const codes = resolveTimetableDataCodes(payload, {
      ...singleGridHint,
      originalCode: "DAY777",
      dayCode: "ORG444",
    });
    assert.equal(codes?.dayCode, "DAY777");
    assert.equal(codes?.originalCode, "ORG444");
  });
});

describe("lesson code split (official baSplit / mTh)", () => {
  it("splits class codes into 3-digit groups", () => {
    assert.deepEqual(splitClassLessonCode(27027, 1000), {
      teacherIndex: 27,
      subjectIndex: 27,
    });
    assert.deepEqual(splitClassLessonCode(135088, 1000), {
      teacherIndex: 88,
      subjectIndex: 135,
    });
    assert.deepEqual(splitClassLessonCode(31104, 100), {
      teacherIndex: 104,
      subjectIndex: 31,
    });
  });

  it("splits teacher codes by 분리", () => {
    assert.deepEqual(splitTeacherLessonCode(31204, 1000), {
      classNumber: 204,
      subjectIndex: 31,
    });
    assert.deepEqual(splitTeacherLessonCode(20431, 100), {
      classNumber: 204,
      subjectIndex: 31,
    });
  });
});

describe("teacher timetable", () => {
  const full = parseFullTimetable(jsonText, singleGridHint);

  function build(teacher: number) {
    const lessons = parseTeacherGridLessons(jsonText, singleGridHint, teacher);
    assert.ok(lessons);
    assert.equal(countTeacherGridMismatches(full, lessons), 0);
    return buildTeacherTimetableGrid(full, teacher, lessons).comciganView;
  }

  it("shows this week's swaps and vacated lessons", () => {
    const view = build(2);
    assert.deepEqual(view.chips[0][1], [
      { classCode: "101", subject: "수학", changed: false, vacated: true },
    ]);
    assert.equal(view.chips[0][2]?.[0]?.subject, "수학");
    assert.equal(view.chips[0][2]?.[0]?.changed, true);
    assert.equal(view.chips[0][2]?.[0]?.originalSubject, "영어");
    assert.equal(view.chips[1][0]?.[0]?.classCode, "102");
  });

  it("includes co-teaching lessons that only the teacher grid knows", () => {
    const view = build(3);
    assert.deepEqual(
      view.chips[2][0]?.map((c) => [c.classCode, c.subject]),
      [["102", "체육"]],
    );
    const classOnly = buildTeacherTimetableGrid(full, 3).comciganView;
    assert.equal(classOnly.chips[2][0]?.length ?? 0, 0);
  });

  it("detects a last period dropped from the daily grid", () => {
    const view = build(3);
    assert.deepEqual(view.chips[3][2], [
      { classCode: "102", subject: "영어", changed: false, vacated: true },
    ]);
  });
});

describe("page data codes", () => {
  it("finds original/daily grids regardless of obfuscated names", () => {
    const page =
      "lCt2('18667_',sc,r,'1');" +
      "성명=H6JW(자료.ABC111[th]);과목명=vO5g(자료.DEF222[sb]);" +
      "{Qz9x=k2Pw(자료.ORG444[학년][반][요일][교시]);Mm1T=k2Pw(자료.DAY777[학년][반][요일][교시]);" +
      "var n1=자료.DAY777[학년][반][요일][0];}";
    const codes = parseDataCodes(page);
    assert.equal(codes.originalCode, "ORG444");
    assert.equal(codes.dayCode, "DAY777");
    assert.equal(codes.teacherCode, "ABC111");
    assert.equal(codes.subjectCode, "DEF222");
  });
});
