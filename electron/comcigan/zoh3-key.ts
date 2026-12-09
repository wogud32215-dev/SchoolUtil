/** 컴시간 `Zoh3` XOR 키 (4278 등) — 하드코딩 폴백 */
export const ZOH3_XOR_KEY_FALLBACK = Buffer.from("J/e_j82kj@,n", "ascii");

/**
 * `/st` 페이지 JS에서 `function Zoh3`의 `String.fromCharCode(...)` 키를 추출합니다.
 */
export function parseZoh3XorKeyFromServicePage(content: string): Buffer | null {
  const fnIdx = content.indexOf("function Zoh3");
  if (fnIdx < 0) return null;
  const slice = content.slice(fnIdx, fnIdx + 600);
  const match = /String\.fromCharCode\(([\d,\s]+)\)/.exec(slice);
  if (!match) return null;
  const codes = match[1]!
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n >= 0 && n <= 255);
  if (codes.length < 4) return null;
  return Buffer.from(codes);
}