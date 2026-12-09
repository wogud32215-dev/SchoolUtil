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
  resolveComciganClassIndices,
  resolveComciganTeacherIndex,
  teachersFromTimetableJson,
  type ComciganClassOption,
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

export function buildTeacherTimetableGrid(
  full: ReturnType<typeof parseFullTimetable>,
  teacherIndex: number,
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

  function ensureChipSlot(day: number, period: number): ComciganLessonChip[] {
    if (!chips[day]) chips[day] = [];
    if (!chips[day][period]) chips[day][period] = [];
    return chips[day][period];
  }

  function appendGridText(day: number, period: number, text: string): void {
    const row = grid[day];
    row[period] = row[period] ? `${row[period]} ${text}` : text;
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
            maxPeriod = Math.max(maxPeriod, p + 1);
            const compact = `${classCode}${cell.subject}`.trim();
            let text = compact;
            if (cell.changed) {
              const orig = origSubject;
              text += orig ? ` (교체·원:${orig})` : ` (교체)`;
            }
            appendGridText(d, p, text);
            ensureChipSlot(d, p).push({
              classCode,
              subject: cell.subject,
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
                subject: cell.subject,
                originalSubject: origSubject || "—",
              });
            }
            continue;
          }

          const origIdx = cell.originalTeacherIndex ?? -1;
          const isVacatedForTeacher =
            origIdx === teacherIndex &&
            origSubject.length > 0 &&
            (cell.removed ||
              (cell.changed && cell.teacherIndex !== teacherIndex));
          if (!isVacatedForTeacher) continue;

          maxPeriod = Math.max(maxPeriod, p + 1);
          const vacatedText = `${classCode}${origSubject} (빠짐)`;
          appendGridText(d, p, vacatedText);
          const slot = ensureChipSlot(d, p);
          const duplicate = slot.some(
            (chip) => chip.classCode === classCode && chip.vacated,
          );
          if (!duplicate) {
            slot.push({
              classCode,
              subject: origSubject,
              changed: false,
              vacated: true,
            });
          }
          const periodTime = periodStartTimes(Math.max(p + 1, 7))[p] ?? "";
          changes.push({
            dayIndex: d,
            period: p + 1,
            dateYmd: weekDates[d] ?? "",
            periodTime,
            classCode,
            subject: "빠짐",
            originalSubject: origSubject,
            vacated: true,
          });
        }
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

export async function fetchTeacherTimetableDirect(
  schoolCode: number,
  teacherName: string,
  teacherIndex: number,
  schoolLabel?: string,
): Promise<TimetableData> {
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
  const { periodCount, grid, substituteFlags, comciganView } =
    buildTeacherTimetableGrid(full, resolved);
  const title =
    schoolLabel?.trim()
      ? `${teacherName} · ${schoolLabel.trim()}`
      : `${teacherName} · 이번 주`;
  return {
    title,
    periodCount,
    grid,
    substituteFlags,
    comciganView,
  };
}
