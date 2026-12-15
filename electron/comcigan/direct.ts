import type {
  ComciganClassLabelMode,
  ComciganLessonChip,
  ComciganSyncedTimetable,
  ComciganTimetableView,
  TimetableData,
  TimetableSubstituteChange,
} from "../store";
import { labelForComciganClassCode } from "./class-labels";
import { periodStartTimes, weekDatesFromMonday } from "./week-meta";
import { fetchText, postComciText } from "./http";
import { decodeComciganResponse } from "./encrypted-response";
import {
  COMCI_BASE_URL,
  buildSchoolSearchRequest,
  buildTimetableRequest,
  getComciganSession,
  patchComciganRoutesFromPayload,
  type ComciganApiRequest,
  type ComciganRoutes,
  type ComciganSession,
} from "./routes";
import { fieldDecodeContext } from "./field-decode";
import {
  listClassesFromFull,
  listTeachersFromTimetableJson,
  parseFullTimetable,
  parseSchoolSearch,
  parseTeacherGridLessons,
  resolveComciganClassIndices,
  resolveComciganTeacherIndex,
  teachersFromTimetableJson,
  type ComciganClassOption,
  type ComciganLessonCell,
  type ComciganTeacherGridLesson,
  type ComciganSchoolRow,
  type ComciganTeacherOption,
} from "./parse";

export type { ComciganClassOption, ComciganSchoolRow, ComciganTeacherOption };

function classLabelForMode(
  classCode: string,
  mode: ComciganClassLabelMode,
): string {
  return labelForComciganClassCode(classCode, mode);
}

async function fetchComciganPayload(
  request: ComciganApiRequest,
  session: ComciganSession,
): Promise<Record<string, unknown>> {
  const token = session.protocol.requestToken;
  const text =
    request.method === "POST"
      ? await postComciText(
          `${COMCI_BASE_URL}${request.path}`,
          request.body ?? "",
          { requestToken: token },
        )
      : await fetchText(`${COMCI_BASE_URL}${request.path}`, {
          requestToken: token,
        });
  return decodeComciganResponse(
    text,
    session.protocol.key,
    session.protocol.version,
  );
}

function timetableJsonText(data: Record<string, unknown>): string {
  return JSON.stringify(data);
}

export async function searchComciganSchools(
  query: string,
): Promise<ComciganSchoolRow[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  const session = await getComciganSession();
  const request = buildSchoolSearchRequest(session, q);
  const data = await fetchComciganPayload(request, session);
  return parseSchoolSearch(timetableJsonText(data), session.protocol);
}

export async function fetchTimetableJson(
  schoolCode: number,
  weekIndex = 1,
): Promise<{
  jsonText: string;
  routes: ComciganRoutes;
  comciganVersion: string | null;
  fieldDecode: ReturnType<typeof fieldDecodeContext>;
}> {
  const session = await getComciganSession();
  const request = buildTimetableRequest(session, schoolCode, weekIndex);
  const data = await fetchComciganPayload(request, session);
  patchComciganRoutesFromPayload(session, data);
  const jsonText = timetableJsonText(data);
  return {
    jsonText,
    routes: session.routes,
    comciganVersion: session.protocol.version,
    fieldDecode: fieldDecodeContext(session.protocol),
  };
}

export async function listComciganTeachers(
  schoolCode: number,
): Promise<ComciganTeacherOption[]> {
  const { jsonText, routes, fieldDecode } = await fetchTimetableJson(schoolCode);
  return listTeachersFromTimetableJson(
    jsonText,
    routes.teacherCode,
    fieldDecode,
  );
}

function classCellAt(
  full: ReturnType<typeof parseFullTimetable>,
  classCode: string,
  day: number,
  period: number,
): ComciganLessonCell | undefined {
  const n = Number(classCode);
  if (!Number.isInteger(n) || n < 100) return undefined;
  return full[Math.floor(n / 100) - 1]?.[(n % 100) - 1]?.[day]?.[period];
}

/**
 * @param teacherLessons 컴시간 교사별 일일 시간표 — 있으면 담당 수업은 이 자료를
 *   기준으로 한다(협력수업 포함). 학급 자료는 원 과목·빠진 수업 표시에만 쓴다.
 */
export function buildTeacherTimetableGrid(
  full: ReturnType<typeof parseFullTimetable>,
  teacherIndex: number,
  teacherLessons?: (ComciganTeacherGridLesson | null)[][] | null,
): {
  periodCount: number;
  grid: string[][];
  substituteFlags: boolean[][];
  comciganView: ComciganTimetableView;
} {
  const dayCount = 5;
  const weekDates = weekDatesFromMonday();
  const changes: TimetableSubstituteChange[] = [];
  const own: ComciganLessonChip[][][] = Array.from({ length: dayCount }, () => []);
  const vacated: ComciganLessonChip[][][] = Array.from(
    { length: dayCount },
    () => [],
  );

  function slot(
    target: ComciganLessonChip[][][],
    day: number,
    period: number,
  ): ComciganLessonChip[] {
    if (!target[day][period]) target[day][period] = [];
    return target[day][period];
  }

  for (let g = 0; g < full.length; g++) {
    const grade = full[g];
    for (let c = 0; c < grade.length; c++) {
      for (let d = 0; d < grade[c].length && d < dayCount; d++) {
        const day = grade[c][d];
        for (let p = 0; p < day.length; p++) {
          const cell = day[p];
          const classCode = String((g + 1) * 100 + (c + 1));
          const origSubject = cell.originalSubject?.trim() ?? "";

          if (cell.teacherIndex === teacherIndex && !cell.removed) {
            slot(own, d, p).push({
              classCode,
              subject: cell.subject,
              changed: cell.changed,
              originalSubject: cell.originalSubject,
            });
            continue;
          }

          const origIdx = cell.originalTeacherIndex ?? -1;
          const isVacatedForTeacher =
            origIdx === teacherIndex &&
            origSubject.length > 0 &&
            (cell.removed ||
              (cell.changed && cell.teacherIndex !== teacherIndex));
          if (!isVacatedForTeacher) continue;
          const target = slot(vacated, d, p);
          if (!target.some((chip) => chip.classCode === classCode)) {
            target.push({
              classCode,
              subject: origSubject,
              changed: false,
              vacated: true,
            });
          }
        }
      }
    }
  }

  if (teacherLessons) {
    for (let d = 0; d < dayCount; d++) {
      const periods = Math.max(
        teacherLessons[d]?.length ?? 0,
        own[d].length,
      );
      for (let p = 0; p < periods; p++) {
        const lesson = teacherLessons[d]?.[p] ?? null;
        const fromClasses = own[d][p] ?? [];
        if (!lesson) {
          own[d][p] = [];
          continue;
        }
        // 합반 수업은 학급 자료 쪽이 반을 모두 담고 있으므로 그대로 둔다
        if (fromClasses.some((chip) => chip.classCode === lesson.classCode)) {
          continue;
        }
        const cell = classCellAt(full, lesson.classCode, d, p);
        own[d][p] = [
          {
            classCode: lesson.classCode,
            subject: lesson.subject,
            changed: lesson.changed,
            originalSubject: lesson.changed ? cell?.originalSubject : undefined,
          },
        ];
      }
    }
  }

  let maxPeriod = 0;
  const chips: ComciganLessonChip[][][] = [];
  for (let d = 0; d < dayCount; d++) {
    chips[d] = [];
    const periods = Math.max(own[d].length, vacated[d].length);
    for (let p = 0; p < periods; p++) {
      const ownChips = own[d][p] ?? [];
      const ownClasses = new Set(ownChips.map((chip) => chip.classCode));
      const vacatedChips = (vacated[d][p] ?? []).filter(
        (chip) => !ownClasses.has(chip.classCode),
      );
      chips[d][p] = [...ownChips, ...vacatedChips];
      if (chips[d][p].length > 0) maxPeriod = Math.max(maxPeriod, p + 1);
    }
  }

  const periodCount = Math.min(12, Math.max(7, maxPeriod || 7));
  const periodTimes = periodStartTimes(periodCount);
  const grid: string[][] = [];
  const substituteFlags: boolean[][] = [];
  for (let d = 0; d < dayCount; d++) {
    grid[d] = [];
    substituteFlags[d] = [];
    for (let p = 0; p < periodCount; p++) {
      if (!chips[d][p]) chips[d][p] = [];
      const texts: string[] = [];
      let flagged = false;
      for (const chip of chips[d][p]) {
        const periodTime = periodTimes[p] ?? "";
        const orig = chip.originalSubject?.trim() ?? "";
        if (chip.vacated) {
          texts.push(`${chip.classCode}${chip.subject} (빠짐)`);
          changes.push({
            dayIndex: d,
            period: p + 1,
            dateYmd: weekDates[d] ?? "",
            periodTime,
            classCode: chip.classCode,
            subject: "빠짐",
            originalSubject: chip.subject,
            vacated: true,
          });
          continue;
        }
        let text = `${chip.classCode}${chip.subject}`.trim();
        if (chip.changed) {
          text += orig ? ` (교체·원:${orig})` : ` (교체)`;
          flagged = true;
          changes.push({
            dayIndex: d,
            period: p + 1,
            dateYmd: weekDates[d] ?? "",
            periodTime,
            classCode: chip.classCode,
            subject: chip.subject,
            originalSubject: orig || "—",
          });
        }
        texts.push(text);
      }
      grid[d][p] = texts.join(" ");
      substituteFlags[d][p] = flagged;
    }
    chips[d].length = periodCount;
  }

  changes.sort(
    (a, b) =>
      a.dayIndex - b.dayIndex ||
      a.period - b.period ||
      a.classCode.localeCompare(b.classCode),
  );

  const comciganView: ComciganTimetableView = {
    weekDates,
    periodTimes,
    chips,
    changes,
  };

  return { periodCount, grid, substituteFlags, comciganView };
}

export function buildClassTimetableGrid(
  full: ReturnType<typeof parseFullTimetable>,
  gradeIndex: number,
  classIndex: number,
  classCode: string,
): {
  periodCount: number;
  grid: string[][];
  substituteFlags: boolean[][];
  comciganView: ComciganTimetableView;
} {
  const dayCount = 5;
  let maxPeriod = 0;
  const grid: string[][] = Array.from({ length: dayCount }, () => []);
  const substituteFlags: boolean[][] = Array.from({ length: dayCount }, () => []);
  const weekDates = weekDatesFromMonday();
  const changes: TimetableSubstituteChange[] = [];
  let chips: ComciganLessonChip[][][] = [];
  const classRow = full[gradeIndex]?.[classIndex];

  if (!classRow) {
    throw new Error("선택한 학급을 시간표에서 찾지 못했습니다.");
  }

  function ensureChipSlot(day: number, period: number): ComciganLessonChip[] {
    if (!chips[day]) chips[day] = [];
    if (!chips[day][period]) chips[day][period] = [];
    return chips[day][period];
  }

  for (let d = 0; d < classRow.length && d < dayCount; d++) {
    const day = classRow[d];
    for (let p = 0; p < day.length; p++) {
      const cell = day[p];
      const subject = cell.subject?.trim() ?? "";
      const teacher = cell.teacher?.trim() ?? "";
      if (!subject && !teacher) continue;

      maxPeriod = Math.max(maxPeriod, p + 1);
      let text = subject;
      if (teacher) {
        text = text ? `${text} · ${teacher}` : teacher;
      }
      if (cell.changed) {
        const orig = cell.originalSubject?.trim() ?? "";
        text += orig ? ` (교체·원:${orig})` : ` (교체)`;
      }
      grid[d][p] = text;
      ensureChipSlot(d, p).push({
        classCode: "",
        subject,
        teacherName: teacher || undefined,
        changed: cell.changed,
        originalSubject: cell.originalSubject,
      });
      if (cell.changed) {
        substituteFlags[d][p] = true;
        const periodTime = periodStartTimes(Math.max(p + 1, 7))[p] ?? "";
        changes.push({
          dayIndex: d,
          period: p + 1,
          dateYmd: weekDates[d] ?? "",
          periodTime,
          classCode,
          subject,
          originalSubject: cell.originalSubject?.trim() || "—",
        });
      }
    }
  }

  const periodCount = Math.min(12, Math.max(7, maxPeriod || 7));
  const periodTimes = periodStartTimes(periodCount);
  for (let d = 0; d < dayCount; d++) {
    while (grid[d].length < periodCount) {
      grid[d].push("");
    }
    while (substituteFlags[d].length < periodCount) {
      substituteFlags[d].push(false);
    }
    if (!chips[d]) chips[d] = [];
    for (let p = 0; p < periodCount; p++) {
      if (!chips[d][p]) chips[d][p] = [];
    }
  }

  changes.sort(
    (a, b) =>
      a.dayIndex - b.dayIndex ||
      a.period - b.period ||
      a.subject.localeCompare(b.subject),
  );

  const comciganView: ComciganTimetableView = {
    weekDates,
    periodTimes,
    chips,
    changes,
  };

  return { periodCount, grid, substituteFlags, comciganView };
}

export async function listComciganClasses(
  schoolCode: number,
  classLabelMode: ComciganClassLabelMode,
): Promise<ComciganClassOption[]> {
  const { jsonText, routes, fieldDecode } = await fetchTimetableJson(schoolCode);
  const full = parseFullTimetable(jsonText, routes, fieldDecode);
  return listClassesFromFull(full, (code) =>
    classLabelForMode(code, classLabelMode),
  );
}

export async function fetchClassTimetableDirect(
  schoolCode: number,
  classCode: string,
  classLabelMode: ComciganClassLabelMode,
  schoolLabel?: string,
): Promise<ComciganSyncedTimetable> {
  const { jsonText, routes, fieldDecode } = await fetchTimetableJson(schoolCode);
  const full = parseFullTimetable(jsonText, routes, fieldDecode);
  const resolved = resolveComciganClassIndices(full, classCode);
  if ("error" in resolved) {
    throw new Error(resolved.error);
  }
  const code = classCode.trim();
  const label = classLabelForMode(code, classLabelMode);
  const { periodCount, grid, substituteFlags, comciganView } =
    buildClassTimetableGrid(
      full,
      resolved.gradeIndex,
      resolved.classIndex,
      code,
    );
  const title = schoolLabel?.trim()
    ? `${label} · ${schoolLabel.trim()}`
    : `${label} · 이번 주`;
  return {
    title,
    periodCount,
    grid,
    substituteFlags,
    comciganView,
  };
}

/**
 * 교사별 일일 시간표의 각 수업이 학급 일일 자료의 같은 칸과 과목이 같은지 본다.
 * 원/일일 자료 판별이나 코드 해석이 어긋나면 여기서 차이가 난다.
 */
export function countTeacherGridMismatches(
  full: ReturnType<typeof parseFullTimetable>,
  teacherLessons: (ComciganTeacherGridLesson | null)[][],
): number {
  let mismatches = 0;
  for (let d = 0; d < teacherLessons.length; d++) {
    const periods = teacherLessons[d] ?? [];
    for (let p = 0; p < periods.length; p++) {
      const lesson = periods[p];
      if (!lesson) continue;
      const cell = classCellAt(full, lesson.classCode, d, p);
      if (!cell || cell.subject !== lesson.subject) mismatches++;
    }
  }
  return mismatches;
}

export async function fetchTeacherTimetableDirect(
  schoolCode: number,
  teacherName: string,
  teacherIndex: number,
  schoolLabel?: string,
): Promise<{ timetable: TimetableData; warning?: string }> {
  const { jsonText, routes, fieldDecode } = await fetchTimetableJson(schoolCode);
  const teachers = teachersFromTimetableJson(
    jsonText,
    routes.teacherCode,
    fieldDecode,
  );
  if (!teachers.length) {
    throw new Error("컴시간 시간표 응답을 읽지 못했습니다.");
  }
  const resolved = resolveComciganTeacherIndex(
    teachers,
    teacherName,
    teacherIndex,
  );
  if (typeof resolved !== "number") {
    throw new Error(resolved.error);
  }
  const full = parseFullTimetable(jsonText, routes, fieldDecode);
  const teacherLessons = parseTeacherGridLessons(
    jsonText,
    routes,
    resolved,
    fieldDecode,
  );
  const { periodCount, grid, substituteFlags, comciganView } =
    buildTeacherTimetableGrid(full, resolved, teacherLessons);
  const title =
    schoolLabel?.trim()
      ? `${teacherName} · ${schoolLabel.trim()}`
      : `${teacherName} · 이번 주`;
  const mismatches = teacherLessons
    ? countTeacherGridMismatches(full, teacherLessons)
    : 0;
  return {
    timetable: {
      title,
      periodCount,
      grid,
      substituteFlags,
      comciganView,
    },
    warning:
      mismatches > 0
        ? `컴시간 자료 검증에서 ${mismatches}칸이 맞지 않습니다. 컴시간 구조가 바뀌었을 수 있으니 컴시간 화면과 비교하고 앱 업데이트를 확인해 주세요.`
        : undefined,
  };
}
