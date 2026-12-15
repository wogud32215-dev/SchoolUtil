import iconv from "iconv-lite";
import type { ComciganFieldDecodeContext } from "./field-decode";
import { FIELD_XOR_KEY_FALLBACKS } from "./zoh3-key";

/** 컴시간 `QnmsbChange` (구 enc*) */
const QNMSB_XOR_KEY = Buffer.from([
  80, 125, 46, 69, 63, 93, 67, 55, 85, 100, 49, 35,
]);

/** 컴시간 `K0eiLN` (8701, 일부 필드) */
const K0EI_XOR_KEY = Buffer.from("z7lSivYC3-[<", "utf8");

/** 컴시간 `X73B` (8253 학교검색·성명·과목) */
const X73B_XOR_KEY = Buffer.from(
  String.fromCharCode(100, 58, 126, 108, 122, 98, 106, 67, 49, 57, 66, 117),
  "ascii",
);

/** 컴시간 `ILd5` (3901 응답 — `String.fromCharCode(100,53,53,61,…)`) */
const D3901_XOR_KEY = Buffer.from(
  String.fromCharCode(100, 53, 53, 61, 52, 61, 35, 73, 46, 98, 36, 69),
  "ascii",
);

type XorKeyId = "zoh3" | "d3901" | "x73b" | "modern" | "legacy";

const XOR_KEYS: Record<Exclude<XorKeyId, "zoh3">, Buffer> = {
  d3901: D3901_XOR_KEY,
  x73b: X73B_XOR_KEY,
  modern: K0EI_XOR_KEY,
  legacy: QNMSB_XOR_KEY,
};

const ALL_STATIC_XOR_KEYS: Exclude<XorKeyId, "zoh3">[] = [
  "d3901",
  "x73b",
  "modern",
  "legacy",
];

const BASE64_FIELD = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** 컴시간 마스킹 성명 (예: 김*, 박○*) */
export const MASKED_TEACHER_NAME =
  /^[가-힣][가-힣○●◯〇*]{0,6}$/;

function looksLikeQnmsbField(value: string): boolean {
  if (!value || value.length < 4 || value.length % 4 !== 0) return false;
  if (!BASE64_FIELD.test(value)) return false;
  if (/[가-힣]/.test(value)) return false;
  return true;
}

/** `enc4278`, `4278` → `4278` */
export function normalizeComciganProtocolVersion(
  version: string | null | undefined,
): string {
  const v = (version ?? "").trim();
  if (!v) return "";
  const enc = /^enc(\d{4})$/i.exec(v);
  if (enc) return enc[1]!;
  if (/^\d{4}$/.test(v)) return v;
  return v;
}

function keyOrderForVersion(version: string | null | undefined): XorKeyId[] {
  const v = normalizeComciganProtocolVersion(version);
  if (v === "7111") return ["zoh3", "d3901", "x73b", "modern", "legacy"];
  if (v === "4278") return ["zoh3", "d3901", "x73b", "modern", "legacy"];
  if (v === "3901") return ["d3901", "zoh3", "x73b", "modern", "legacy"];
  if (v === "8253") return ["x73b", "d3901", "zoh3", "modern", "legacy"];
  if (v === "8701") return ["modern", "zoh3", "d3901", "x73b", "legacy"];
  return ["zoh3", "d3901", "x73b", "modern", "legacy"];
}

function fieldXorKeysToTry(ctx?: ComciganFieldDecodeContext | null): Buffer[] {
  const out: Buffer[] = [];
  const sessionKey = ctx?.fieldXorKey;
  if (sessionKey && sessionKey.length > 0) out.push(sessionKey);
  for (const fb of FIELD_XOR_KEY_FALLBACKS) {
    if (!out.some((k) => k.equals(fb))) out.push(fb);
  }
  return out;
}

function xorFieldDecode(raw: Buffer, key: Buffer): string | null {
  const out = Buffer.alloc(raw.length);
  for (let i = 0; i < raw.length; i++) {
    out[i] = raw[i]! ^ key[i % key.length]!;
  }
  const asciiOnly = out.length > 0 && [...out].every((b) => b >= 32 && b <= 126);
  if (asciiOnly) {
    return out.toString("ascii").replace(/\0/g, "");
  }
  try {
    const euc = iconv.decode(out, "euc-kr").replace(/\0/g, "");
    if (euc && !euc.includes("\uFFFD")) return euc;
  } catch {
    /* ignore */
  }
  const utf8 = out.toString("utf8").replace(/\0/g, "");
  if (utf8 && !utf8.includes("\uFFFD")) return utf8;
  return null;
}

function decodeScore(text: string): number {
  const hangul = text.match(/[가-힣]/g)?.length ?? 0;
  const latin = text.match(/[a-zA-Z]/g)?.length ?? 0;
  const digits = text.match(/\d/g)?.length ?? 0;
  const hanja = text.match(/[\u4E00-\u9FFF]/g)?.length ?? 0;
  const weird =
    text.match(/[^\w\s가-힣○●◯〇*·.,()/\-]/gu)?.length ?? 0;
  let score = hangul * 4 + Math.min(text.length, 40);
  if (text.includes("\uFFFD")) score -= 1000;
  score -= latin * 18;
  score -= digits * 12;
  score -= hanja * 14;
  score -= weird * 22;
  if (MASKED_TEACHER_NAME.test(text.trim())) score += 80;
  if (hangul > 0 && latin === 0 && hanja === 0 && text.length <= 32) {
    score += 12;
  }
  return score;
}

function collectXorDecodes(
  raw: Buffer,
  ctx?: ComciganFieldDecodeContext | null,
): string[] {
  const version = ctx?.version;
  const ordered = keyOrderForVersion(version);
  const seen = new Set<string>();
  const out: string[] = [];
  const tryFieldXorKeys = () => {
    for (const key of fieldXorKeysToTry(ctx)) {
      const text = xorFieldDecode(raw, key);
      if (!text) continue;
      const trimmed = text.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      out.push(text);
    }
  };

  const tryKey = (id: Exclude<XorKeyId, "zoh3">) => {
    const text = xorFieldDecode(raw, XOR_KEYS[id]);
    if (!text) return;
    const trimmed = text.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    out.push(text);
  };

  const orderedHasZoh3 = ordered.includes("zoh3");
  for (const id of ordered) {
    if (id === "zoh3") tryFieldXorKeys();
    else tryKey(id);
  }
  for (const id of ALL_STATIC_XOR_KEYS) {
    if (ordered.includes(id)) continue;
    tryKey(id);
  }
  if (!orderedHasZoh3) tryFieldXorKeys();
  return out;
}


/**
 * 공식 페이지와 같은 방식: `/st`에서 뽑은 세션 키로 XOR 후 EUC-KR 엄격 디코딩.
 * 세션 키가 없거나 결과가 깨지면 null (후보 키 추정으로 넘어감).
 */
function decodeWithSessionKey(
  raw: Buffer,
  ctx: ComciganFieldDecodeContext,
): string | null {
  const key = ctx.fieldXorKey;
  if (!key || key.length === 0) return null;
  const out = Buffer.alloc(raw.length);
  for (let i = 0; i < raw.length; i++) {
    out[i] = raw[i]! ^ key[i % key.length]!;
  }
  let text: string;
  try {
    text = iconv.decode(out, "euc-kr").replace(/\0/g, "");
  } catch {
    return null;
  }
  if (!text.trim() || text.includes("\uFFFD")) return null;
  if (/[\u0000-\u001F\u007F]/.test(text)) return null;
  return text;
}

function decodeContextFromArgs(
  versionOrCtx?: string | null | ComciganFieldDecodeContext,
  fieldXorKey?: Buffer | null,
): ComciganFieldDecodeContext {
  if (
    versionOrCtx &&
    typeof versionOrCtx === "object" &&
    ("version" in versionOrCtx || "fieldXorKey" in versionOrCtx)
  ) {
    return versionOrCtx;
  }
  return {
    version: typeof versionOrCtx === "string" ? versionOrCtx : null,
    fieldXorKey: fieldXorKey ?? null,
  };
}

/** XOR 오판·깨진 문자열 (교사 목록에서만 제외) */
export function isGarbledComciganTeacherName(text: string): boolean {
  const t = text.trim();
  if (!t || t === "*") return true;
  if (t.includes("\uFFFD")) return true;
  if (/[a-zA-Z]/.test(t)) return true;
  if (/[\u4E00-\u9FFF]/.test(t)) return true;
  if (/\d/.test(t)) return true;
  if (/[‰×³=!@#$%^&]/.test(t)) return true;
  if (/[()[\]{}<>]/.test(t)) return true;
  return false;
}

/** 컴시간 교사 선택 목록에 쓸 수 있는 성명인지 */
export function looksLikeComciganTeacherName(text: string): boolean {
  const t = text.trim();
  if (isGarbledComciganTeacherName(t)) return false;
  return MASKED_TEACHER_NAME.test(t);
}

export function qnmsbChangeTeacherField(
  encoded: unknown,
  versionOrCtx?: string | null | ComciganFieldDecodeContext,
  fieldXorKey?: Buffer | null,
): string {
  const ctx = decodeContextFromArgs(versionOrCtx, fieldXorKey);
  if (encoded == null || encoded === "") return "";
  if (typeof encoded !== "string") return String(encoded);
  const plain = encoded.trim();
  if (!looksLikeQnmsbField(plain)) return plain;

  let raw: Buffer;
  try {
    raw = Buffer.from(plain, "base64");
  } catch {
    return plain;
  }
  if (raw.length === 0) return "";

  const primary = decodeWithSessionKey(raw, ctx)?.trim();
  if (primary && looksLikeComciganTeacherName(primary)) return primary;

  const candidates = collectXorDecodes(raw, ctx);
  for (const candidate of candidates) {
    const trimmed = candidate.trim();
    if (looksLikeComciganTeacherName(trimmed)) return trimmed;
  }

  if (candidates.length > 0) {
    const best = candidates.reduce((a, b) =>
      decodeScore(a) >= decodeScore(b) ? a : b,
    );
    if (looksLikeComciganTeacherName(best)) return best.trim();
  }

  const fallback = qnmsbChange(encoded, ctx);
  if (!looksLikeComciganTeacherName(fallback)) return "";
  return fallback.trim();
}

export function qnmsbChange(
  encoded: unknown,
  versionOrCtx?: string | null | ComciganFieldDecodeContext,
  fieldXorKey?: Buffer | null,
): string {
  const ctx = decodeContextFromArgs(versionOrCtx, fieldXorKey);
  if (encoded == null || encoded === "") return "";
  if (typeof encoded !== "string") return String(encoded);
  if (!looksLikeQnmsbField(encoded)) return encoded;

  let raw: Buffer;
  try {
    raw = Buffer.from(encoded, "base64");
  } catch {
    return encoded;
  }
  if (raw.length === 0) return "";

  const primary = decodeWithSessionKey(raw, ctx);
  if (primary) return primary;

  const candidates = collectXorDecodes(raw, ctx);
  for (const candidate of candidates) {
    const trimmed = candidate.trim();
    if (/^\d{4,7}$/.test(trimmed)) return trimmed;
  }
  if (candidates.length === 0) return encoded;
  if (candidates.length === 1) return candidates[0]!;
  return candidates.reduce((best, cur) =>
    decodeScore(cur) > decodeScore(best) ? cur : best,
  );
}

export function qnmsbChangeNumber(
  encoded: unknown,
  versionOrCtx?: string | null | ComciganFieldDecodeContext,
  fieldXorKey?: Buffer | null,
): number | null {
  const ctx = decodeContextFromArgs(versionOrCtx, fieldXorKey);
  const plain = qnmsbChange(encoded, ctx).trim();
  if (!plain) return null;
  const n = Number(plain);
  return Number.isFinite(n) ? n : null;
}