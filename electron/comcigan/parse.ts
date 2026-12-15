import iconv from "iconv-lite";
import {
  fieldDecodeContext,
  type ComciganFieldDecodeContext,
} from "./field-decode";
import {
  looksLikeComciganTeacherName,
  qnmsbChange,
  qnmsbChangeNumber,
  qnmsbChangeTeacherField,
} from "./nmsb-change";
import type { ServiceProtocol } from "./service-protocol";

function asDecodeCtx(
  versionOrCtx?: string | null | ComciganFieldDecodeContext,
): ComciganFieldDecodeContext {
  if (
    versionOrCtx &&
    typeof versionOrCtx === "object" &&
    ("version" in versionOrCtx || "fieldXorKey" in versionOrCtx)
  ) {
    return versionOrCtx;
  }
  if (typeof versionOrCtx === "string") {
    return { version: versionOrCtx, fieldXorKey: null };
  }
  return { version: null, fieldXorKey: null };
}

export type ComciganSchoolRow = {
  regionCode: number;
  regionName: string;
  schoolName: string;
  schoolCode: number;
};

export type ComciganLessonCell = {
  subject: string;
  teacher: string;
  /** 컴시간 `자료*` 교사 배열 인덱스 (-1 = 없음) */
  teacherIndex: number;
  changed: boolean;
  /** 이번 주 현재 칸은 비었으나 원래 수업이 있었음 (취소·공강) */
  removed?: boolean;
  originalSubject?: string;
  originalTeacher?: string;
  originalTeacherIndex?: number;
};

export type ComciganTeacherOption = {
  index: number;
  name: string;
  label: string;
};

export type ComciganClassOption = {
  classCode: string;
  label: string;
};

export function decodeComciResponseText(buf: Buffer): string {
  const utf8 = buf.toString("utf8");
  if (utf8.includes("자료") || utf8.includes("학교검색")) {
    return utf8.replace(/\0/g, "");
  }
  return iconv.decode(buf, "euc-kr").replace(/\0/g, "");
}

function resolveSchoolCodeFromRow(
  row: unknown[],
  divisor: number | null | undefined,
  offset: number,
  decodeCtx?: ComciganFieldDecodeContext,
): number | null {
  let schoolCode: number | null = null;
  const fallback = row[3];
  if (typeof fallback === "number" && Number.isFinite(fallback)) {
    schoolCode = fallback;
  } else {
    schoolCode = qnmsbChangeNumber(fallback, decodeCtx);
  }

  if (divisor && divisor > 0 && typeof row[0] === "number") {
    const column = Math.floor(row[0] / divisor) + offset;
    if (column >= 3 && column < row.length) {
      const cell = row[column];
      if (typeof cell === "number" && Number.isFinite(cell)) {
        schoolCode = cell;
      } else {
        const decoded = qnmsbChangeNumber(cell, decodeCtx);
        if (decoded != null) schoolCode = decoded;
      }
    }
  }

  return schoolCode;
}

/** 컴시간 `Q성명` — 복호화 후 마스킹 `*` 처리 */
export function normalizeComciganTeacherName(
  encoded: unknown,
  versionOrCtx?: string | null | ComciganFieldDecodeContext,
): string {
  const name = qnmsbChangeTeacherField(encoded, versionOrCtx);
  if (
    (name.includes("*") && !name.startsWith("*") && !name.endsWith("*")) ||
    (name.length === 2 && name[1] === "*")
  ) {
    return name;
  }
  return name.replace("*", "");
}

function decodeComciganTeachers(
  raw: unknown,
  versionOrCtx?: string | null | ComciganFieldDecodeContext,
): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => normalizeComciganTeacherName(item, versionOrCtx));
}

function decodeComciganSubjects(
  raw: unknown,
  versionOrCtx?: string | null | ComciganFieldDecodeContext,
): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => qnmsbChange(item, versionOrCtx));
}

export function parseSchoolSearch(
  jsonText: string,
  protocol?: Pick<
    ServiceProtocol,
    "schoolDivisor" | "schoolOffset" | "version" | "fieldXorKey"
  >,
): ComciganSchoolRow[] {
  const data = JSON.parse(jsonText) as {
    학교검색?: unknown[][];
  };
  const rows = data.학교검색 ?? [];
  const divisor = protocol?.schoolDivisor;
  const offset = protocol?.schoolOffset ?? 0;
  const decodeCtx = fieldDecodeContext(protocol);
  const out: ComciganSchoolRow[] = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 4) continue;
    const regionCode = row[0];
    if (typeof regionCode !== "number") continue;
    if (regionCode === 0) continue;

    const schoolCode = resolveSchoolCodeFromRow(row, divisor, offset, decodeCtx);
    if (schoolCode == null || schoolCode <= 0) continue;

    out.push({
      regionCode,
      regionName: qnmsbChange(row[1], decodeCtx),
      schoolName: qnmsbChange(row[2], decodeCtx),
      schoolCode,
    });
  }
  return out;
}

type RawTimetableJson = Record<string, unknown>;

function nestedDepth(value: unknown): number {
  if (!Array.isArray(value)) return 0;
  if (value.length === 0) return 1;
  return 1 + Math.max(...value.map((item) => nestedDepth(item)));
}

export type ComciganTimetableDataCodes = {
  teacherCode: string;
  subjectCode: string;
  originalCode: string;
  dayCode: string;
  /** 교사별 일일 시간표 (`[교사][요일][교시]`) — 교차 검증용 */
  teacherGridCode?: string;
};

const MATERIAL_KEY = /^[A-Z]{3}\d{3}$/;

function materialPool(data: RawTimetableJson): Record<string, unknown> {
  const pool: Record<string, unknown> = { ...data };
  const bag = data.자료;
  if (bag && typeof bag === "object" && !Array.isArray(bag)) {
    Object.assign(pool, bag as Record<string, unknown>);
  }
  return pool;
}

function isCodeList(value: unknown): value is unknown[] {
  return (
    Array.isArray(value) &&
    value.length >= 2 &&
    value.every((item) => typeof item === "string" || typeof item === "number")
  );
}

function readTeacherCount(pool: Record<string, unknown>): number | null {
  const n = Number(pool["교사수"]);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function readGradeClassCounts(pool: Record<string, unknown>): number[] | null {
  const raw = pool["학급수"];
  if (!Array.isArray(raw) || raw.length < 2) return null;
  if (!raw.every((n) => typeof n === "number")) return null;
  return raw as number[];
}

/** 컴시간 `자료.분리` (없으면 100 — 공식 페이지와 동일) */
function readSeparator(pool: Record<string, unknown>): number {
  const n = Number(pool["분리"]);
  return Number.isInteger(n) && n > 0 ? n : 100;
}

function isLessonValue(raw: unknown): boolean {
  if (typeof raw === "number") return raw > 0;
  if (typeof raw !== "string") return false;
  return /^>?\d+$/.test(raw.trim()) && parsePeriodCode(raw) > 0;
}

/** `[학년수, [반수, [요일수, [교시수, 코드…]…]…]…]` 형태인지 */
function isClassGrid(value: unknown, gradeClassCounts: number[] | null): boolean {
  if (!Array.isArray(value) || typeof value[0] !== "number") return false;
  const grades = value[0];
  if (!Number.isInteger(grades) || grades < 1 || grades > 12) return false;
  if (value.length < grades + 1) return false;
  if (gradeClassCounts && gradeClassCounts.length - 1 !== grades) return false;
  for (let g = 1; g <= grades; g++) {
    const row = value[g];
    if (!Array.isArray(row) || typeof row[0] !== "number") return false;
  }
  return nestedDepth(value) >= 4;
}

function scanClassGrid(value: unknown[]): { lessons: number; markers: number } {
  let lessons = 0;
  let markers = 0;
  for (let g = 1; g < value.length; g++) {
    const grade = value[g];
    if (!Array.isArray(grade)) continue;
    for (let c = 1; c < grade.length; c++) {
      const cls = grade[c];
      if (!Array.isArray(cls)) continue;
      for (let d = 1; d < cls.length; d++) {
        const day = cls[d];
        if (!Array.isArray(day)) continue;
        for (let p = 1; p < day.length; p++) {
          const raw = day[p];
          if (isLessonValue(raw)) lessons++;
          if (isComciganMarkedChange(raw)) markers++;
        }
      }
    }
  }
  return { lessons, markers };
}

function isTeacherGrid(value: unknown, teacherCount: number | null): boolean {
  return (
    teacherCount != null &&
    Array.isArray(value) &&
    value[0] === teacherCount &&
    value.length === teacherCount + 1 &&
    nestedDepth(value) >= 3
  );
}

/**
 * 응답(payload) 구조로 자료 코드를 판별한다.
 * 컴시간은 업데이트마다 자료 코드·페이지 변수명을 바꾸므로 페이지 정규식(`hint`)은
 * 참고만 하고, 실제 응답과 맞지 않으면 구조 판별 결과를 쓴다.
 */
export function resolveTimetableDataCodes(
  data: RawTimetableJson,
  hint?: Partial<ComciganTimetableDataCodes>,
): ComciganTimetableDataCodes | null {
  const pool = materialPool(data);
  const teacherCount = readTeacherCount(pool);
  const gradeClassCounts = readGradeClassCounts(pool);

  const lists: { key: string; value: unknown[] }[] = [];
  const classGrids: { key: string; markers: number }[] = [];
  let teacherGridCode = "";
  for (const [key, value] of Object.entries(pool)) {
    if (!MATERIAL_KEY.test(key)) continue;
    if (isCodeList(value)) {
      lists.push({ key, value });
      continue;
    }
    if (isTeacherGrid(value, teacherCount)) {
      teacherGridCode ||= key;
      continue;
    }
    if (isClassGrid(value, gradeClassCounts)) {
      const scan = scanClassGrid(value as unknown[]);
      if (scan.lessons > 0) classGrids.push({ key, markers: scan.markers });
    }
  }

  const hintList = (code: string | undefined) =>
    code ? lists.find((l) => l.key === code) : undefined;

  // 교사 목록: 첫 칸이 문자열(빈 이름), 길이 = 교사수 + 1
  const teacherFits = (l: { value: unknown[] }) =>
    typeof l.value[0] === "string" &&
    (teacherCount == null || l.value.length === teacherCount + 1);
  const hintedTeacher = hintList(hint?.teacherCode);
  const teacher =
    hintedTeacher && teacherFits(hintedTeacher)
      ? hintedTeacher
      : [...lists]
          .filter(teacherFits)
          .sort((a, b) => b.value.length - a.value.length)[0];
  if (!teacher) return null;

  // 과목 목록: 첫 칸이 과목 수(숫자)
  const rest = lists.filter((l) => l.key !== teacher.key);
  const hintedSubject = hintList(hint?.subjectCode);
  const subject =
    hintedSubject && hintedSubject.key !== teacher.key
      ? hintedSubject
      : ([...rest]
          .filter((l) => typeof l.value[0] === "number")
          .sort((a, b) => b.value.length - a.value.length)[0] ??
        [...rest].sort((a, b) => b.value.length - a.value.length)[0]);
  if (!subject) return null;

  let originalCode = "";
  let dayCode = "";
  const gridKeys = classGrids.map((g) => g.key);
  if (classGrids.length >= 2) {
    const hintPairOk =
      !!hint?.originalCode &&
      !!hint?.dayCode &&
      hint.originalCode !== hint.dayCode &&
      gridKeys.includes(hint.originalCode) &&
      gridKeys.includes(hint.dayCode);
    if (hintPairOk) {
      originalCode = hint!.originalCode!;
      dayCode = hint!.dayCode!;
    } else {
      const marked = classGrids.find((g) => g.markers > 0)?.key;
      const hintedDay =
        hint?.dayCode && gridKeys.includes(hint.dayCode) ? hint.dayCode : "";
      dayCode = marked ?? (hintedDay || gridKeys[1]!);
      const hintedOriginal =
        hint?.originalCode &&
        hint.originalCode !== dayCode &&
        gridKeys.includes(hint.originalCode)
          ? hint.originalCode
          : "";
      originalCode = hintedOriginal || gridKeys.find((k) => k !== dayCode)!;
    }
    // 변경 표시(`>`)는 일일 자료에만 붙는다
    const markersOf = (key: string) =>
      classGrids.find((g) => g.key === key)?.markers ?? 0;
    if (markersOf(originalCode) > 0 && markersOf(dayCode) === 0) {
      [originalCode, dayCode] = [dayCode, originalCode];
    }
  } else if (classGrids.length === 1) {
    originalCode = gridKeys[0]!;
    dayCode = gridKeys[0]!;
  } else {
    const exists = (code: string | undefined) =>
      !!code && nestedDepth(resolveComciganMaterial(data, code)) >= 4;
    if (!exists(hint?.originalCode) || !exists(hint?.dayCode)) return null;
    originalCode = hint!.originalCode!;
    dayCode = hint!.dayCode!;
  }

  return {
    teacherCode: teacher.key,
    subjectCode: subject.key,
    originalCode,
    dayCode,
    teacherGridCode: teacherGridCode || undefined,
  };
}

export function inferTimetableDataCodes(
  data: RawTimetableJson,
): ComciganTimetableDataCodes | null {
  return resolveTimetableDataCodes(data);
}

function resolveComciganMaterial(
  data: RawTimetableJson,
  code: string,
): unknown {
  const direct = data[code];
  if (direct !== undefined) return direct;
  const flat = data[`자료${code}`];
  if (flat !== undefined) return flat;
  const bag = data.자료;
  if (bag && typeof bag === "object" && !Array.isArray(bag)) {
    const nested = (bag as Record<string, unknown>)[code];
    if (nested !== undefined) return nested;
  }
  return undefined;
}

/** 컴시간 «변경알림» 학교: `>` 접두가 있을 때만 이번 주 변경으로 본다 */
export function isComciganMarkedChange(raw: unknown): boolean {
  return typeof raw === "string" && raw.trim().startsWith(">");
}

/** 공식 페이지 `baSplit`과 같은 기준으로 변경 여부를 판단한다 */
function comciganCellChanged(
  rawNow: unknown,
  rawOrigin: unknown,
  changeNotifications: boolean,
): boolean {
  if (changeNotifications) return isComciganMarkedChange(rawNow);
  return String(rawNow ?? 0) !== String(rawOrigin ?? 0);
}

/** 교시 코드: 숫자 또는 교체 표시 접두(`>13013` 등) */
export function parsePeriodCode(raw: unknown): number {
  if (raw === 0 || raw === "0" || raw === "" || raw == null) return 0;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  const s = String(raw).trim();
  if (!s) return 0;
  const digits = s.replace(/^[^0-9]+/, "");
  if (!digits) return 0;
  const n = Number(digits);
  return Number.isFinite(n) ? n : 0;
}

/**
 * 학급 시간표 코드 → 교사·과목 인덱스.
 * 공식 `baSplit`: 3자리씩 끊어 교사 = 끝 3자리, 과목 = 나머지 % 분리.
 */
export function splitClassLessonCode(
  code: number,
  separator: number,
): { teacherIndex: number; subjectIndex: number } {
  return {
    teacherIndex: code % 1000,
    subjectIndex: Math.floor(code / 1000) % separator,
  };
}

/** 교사 시간표 코드 → 학급 번호(학년×100+반)·과목 인덱스 (공식 `mTh`/`mSb`) */
export function splitTeacherLessonCode(
  code: number,
  separator: number,
): { classNumber: number; subjectIndex: number } {
  if (separator === 100) {
    return { classNumber: Math.floor(code / 100), subjectIndex: code % 100 };
  }
  return {
    classNumber: code % separator,
    subjectIndex: Math.floor(code / separator),
  };
}

function decodePeriodCell(
  raw: unknown,
  teachers: string[],
  subjects: string[],
  separator: number,
): { subject: string; teacher: string; teacherIndex: number } {
  const code = parsePeriodCode(raw);
  if (!code) {
    return { subject: "", teacher: "", teacherIndex: -1 };
  }
  const split = splitClassLessonCode(code, separator);
  const teacherIndex = split.teacherIndex;
  const subject = subjects[split.subjectIndex] ?? "";
  const teacher = teachers[teacherIndex] ?? "";
  return {
    subject: subject && subject !== "19" ? subject : subject ? "—" : "",
    teacher: teacher && teacher !== "*" ? teacher : "",
    teacherIndex: teacher && teacher !== "*" ? teacherIndex : -1,
  };
}

function resolvePeriodsPerDay(
  data: RawTimetableJson,
): number[][] | undefined {
  const direct = data["요일별시수"];
  if (Array.isArray(direct)) {
    return direct as number[][];
  }
  const bag = data.자료;
  if (bag && typeof bag === "object" && !Array.isArray(bag)) {
    const nested = (bag as Record<string, unknown>)["요일별시수"];
    if (Array.isArray(nested)) return nested as number[][];
  }
  return undefined;
}

const MAX_PERIODS = 12;

export function parseFullTimetable(
  jsonText: string,
  codes: Partial<ComciganTimetableDataCodes>,
  versionOrCtx?: string | null | ComciganFieldDecodeContext,
): ComciganLessonCell[][][][] {
  const decodeCtx = asDecodeCtx(versionOrCtx);
  const data = JSON.parse(jsonText) as RawTimetableJson;
  const resolved = resolveTimetableDataCodes(data, codes);
  if (!resolved) {
    throw new Error("컴시간 시간표 응답을 읽지 못했습니다.");
  }
  const teachers = decodeComciganTeachers(
    resolveComciganMaterial(data, resolved.teacherCode),
    decodeCtx,
  );
  const subjects = decodeComciganSubjects(
    resolveComciganMaterial(data, resolved.subjectCode),
    decodeCtx,
  );
  const original = resolveComciganMaterial(data, resolved.originalCode) as
    | number[][][][]
    | undefined;
  const now = resolveComciganMaterial(data, resolved.dayCode) as
    | number[][][][]
    | undefined;

  if (!teachers?.length || !subjects?.length || !original || !now) {
    throw new Error("컴시간 시간표 응답을 읽지 못했습니다.");
  }

  const changeNotifications = String(data["변경알림"] ?? "") === "1";
  const periodsPerDay = resolvePeriodsPerDay(data);
  const separator = readSeparator(materialPool(data));

  const result: ComciganLessonCell[][][][] = [];

  for (let gi = 1; gi < now.length; gi++) {
    const gradeRow: ComciganLessonCell[][][] = [];
    for (let ci = 1; ci < (now[gi]?.length ?? 0); ci++) {
      const classRow: ComciganLessonCell[][] = [];
      for (let di = 1; di < (now[gi][ci]?.length ?? 0); di++) {
        const dayRow: ComciganLessonCell[] = [];
        const nowDay = now[gi]?.[ci]?.[di];
        const origDay = original[gi]?.[ci]?.[di];
        const dayLessonCount = parsePeriodCode(nowDay?.[0]);
        const scheduledPeriods = Number(periodsPerDay?.[gi]?.[di] ?? 0) || 0;
        // 일일 자료가 원 자료보다 짧으면 뒤쪽 교시가 빠진 것이므로 둘 중 긴 쪽까지 본다
        const lastPeriod = Math.min(
          MAX_PERIODS,
          Math.max(
            (nowDay?.length ?? 1) - 1,
            (origDay?.length ?? 1) - 1,
            scheduledPeriods,
          ),
        );
        for (let pi = 1; pi <= lastPeriod; pi++) {
          const rawNow = nowDay?.[pi];
          const rawOrigin = origDay?.[pi];
          const pNow = parsePeriodCode(rawNow);
          const pOrigin = parsePeriodCode(rawOrigin);
          let changed = comciganCellChanged(
            rawNow,
            rawOrigin,
            changeNotifications,
          );
          if (
            pNow === 0 &&
            pi > dayLessonCount &&
            pi <= scheduledPeriods
          ) {
            changed = true;
          }
          const removed = changed && pNow === 0;
          const nowCell = decodePeriodCell(
            rawNow,
            teachers,
            subjects,
            separator,
          );
          const cell: ComciganLessonCell = {
            subject: nowCell.subject,
            teacher: nowCell.teacher,
            teacherIndex: nowCell.teacherIndex,
            changed,
            removed: removed || undefined,
          };
          if (pOrigin > 0) {
            const origCell = decodePeriodCell(
              rawOrigin,
              teachers,
              subjects,
              separator,
            );
            cell.originalSubject = origCell.subject;
            cell.originalTeacher = origCell.teacher;
            if (origCell.teacherIndex >= 0) {
              cell.originalTeacherIndex = origCell.teacherIndex;
            }
          }
          dayRow.push(cell);
        }
        classRow.push(dayRow);
      }
      gradeRow.push(classRow);
    }
    result.push(gradeRow);
  }

  return result;
}

export type ComciganTeacherGridLesson = {
  /** 학년×100+반 (예 "204") */
  classCode: string;
  subject: string;
  changed: boolean;
};

/**
 * 컴시간 교사별 일일 시간표 → `[요일 0~4][교시 0~]` 수업 (없으면 null).
 * 학급 자료에는 교사가 한 명만 들어가므로 협력수업 교사는 이 자료로만 알 수 있다.
 * 응답에 교사 시간표가 없으면 null.
 */
export function parseTeacherGridLessons(
  jsonText: string,
  codes: Partial<ComciganTimetableDataCodes>,
  teacherIndex: number,
  versionOrCtx?: string | null | ComciganFieldDecodeContext,
): (ComciganTeacherGridLesson | null)[][] | null {
  const data = JSON.parse(jsonText) as RawTimetableJson;
  const resolved = resolveTimetableDataCodes(data, codes);
  if (!resolved?.teacherGridCode) return null;
  const grid = resolveComciganMaterial(data, resolved.teacherGridCode);
  if (!Array.isArray(grid)) return null;
  const row = grid[teacherIndex];
  if (!Array.isArray(row)) return null;
  const subjects = decodeComciganSubjects(
    resolveComciganMaterial(data, resolved.subjectCode),
    asDecodeCtx(versionOrCtx),
  );
  const separator = readSeparator(materialPool(data));
  const out: (ComciganTeacherGridLesson | null)[][] = [];
  for (let di = 1; di <= 5; di++) {
    const day = row[di];
    const periods: (ComciganTeacherGridLesson | null)[] = [];
    if (Array.isArray(day)) {
      for (let pi = 1; pi < day.length && pi <= MAX_PERIODS; pi++) {
        const code = parsePeriodCode(day[pi]);
        if (code <= 0) {
          periods.push(null);
          continue;
        }
        const split = splitTeacherLessonCode(code, separator);
        periods.push({
          classCode: String(split.classNumber),
          subject: subjects[split.subjectIndex] ?? "",
          changed: isComciganMarkedChange(day[pi]),
        });
      }
    }
    out.push(periods);
  }
  return out;
}

function isComciganTeacherName(name: unknown): name is string {
  return typeof name === "string" && looksLikeComciganTeacherName(name);
}

export function buildComciganTeacherOptions(
  teachers: string[],
): ComciganTeacherOption[] {
  const nameCounts = new Map<string, number>();
  for (let index = 0; index < teachers.length; index++) {
    const name = teachers[index];
    if (!isComciganTeacherName(name)) continue;
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  }
  const options: ComciganTeacherOption[] = [];
  for (let index = 0; index < teachers.length; index++) {
    const name = teachers[index];
    if (!isComciganTeacherName(name)) continue;
    const duplicate = (nameCounts.get(name) ?? 0) > 1;
    options.push({
      index,
      name,
      label: duplicate ? `${name} (#${index})` : name,
    });
  }
  return options;
}

export function listTeachersFromTimetableJson(
  jsonText: string,
  teacherCode: string,
  versionOrCtx?: string | null | ComciganFieldDecodeContext,
): ComciganTeacherOption[] {
  const data = JSON.parse(jsonText) as RawTimetableJson;
  const teachers = decodeComciganTeachers(
    resolveComciganMaterial(data, teacherCode),
    versionOrCtx,
  );
  if (!teachers.length) return [];
  return buildComciganTeacherOptions(teachers);
}

export function teachersFromTimetableJson(
  jsonText: string,
  teacherCode: string,
  versionOrCtx?: string | null | ComciganFieldDecodeContext,
): string[] {
  const data = JSON.parse(jsonText) as RawTimetableJson;
  return decodeComciganTeachers(
    resolveComciganMaterial(data, teacherCode),
    versionOrCtx,
  );
}

export function listClassesFromFull(
  full: ComciganLessonCell[][][][],
  labelForCode: (classCode: string) => string,
): ComciganClassOption[] {
  const options: ComciganClassOption[] = [];
  for (let g = 0; g < full.length; g++) {
    const grade = full[g];
    for (let c = 0; c < grade.length; c++) {
      const classCode = String((g + 1) * 100 + (c + 1));
      options.push({
        classCode,
        label: labelForCode(classCode),
      });
    }
  }
  return options;
}

export function resolveComciganClassIndices(
  full: ComciganLessonCell[][][][],
  classCode: string,
): { gradeIndex: number; classIndex: number } | { error: string } {
  const trimmed = classCode.trim();
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 100) {
    return { error: "학급을 선택해 주세요." };
  }
  const grade = Math.floor(n / 100);
  const classNum = n % 100;
  if (grade < 1 || classNum < 1) {
    return { error: "학급을 선택해 주세요." };
  }
  const gradeIndex = grade - 1;
  const classIndex = classNum - 1;
  if (!full[gradeIndex]?.[classIndex]) {
    return { error: "선택한 학급을 시간표에서 찾지 못했습니다." };
  }
  return { gradeIndex, classIndex };
}

export function resolveComciganTeacherIndex(
  teachers: string[],
  teacherName: string,
  storedIndex: number,
): number | { error: string } {
  const name = teacherName.trim();
  if (!name) {
    return { error: "교사를 선택해 주세요." };
  }

  if (
    Number.isInteger(storedIndex) &&
    storedIndex >= 0 &&
    storedIndex < teachers.length
  ) {
    const at = teachers[storedIndex]?.trim() ?? "";
    if (at === name) return storedIndex;
  }

  const matches: number[] = [];
  for (let i = 0; i < teachers.length; i++) {
    if (teachers[i]?.trim() === name) matches.push(i);
  }
  if (matches.length === 1) return matches[0]!;
  if (matches.length === 0) {
    return { error: "선택한 교사를 시간표에서 찾지 못했습니다." };
  }
  return {
    error:
      "같은 이름의 교사가 여러 명입니다. 설정에서 교사를 다시 선택해 주세요.",
  };
}
