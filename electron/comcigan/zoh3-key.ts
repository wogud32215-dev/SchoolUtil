/** 컴시간 `h83b` (7111) — 하드코딩 폴백 */
export const H83B_XOR_KEY_FALLBACK = Buffer.from("5+Uh=qttr.Up:", "ascii");

/** 컴시간 `Zoh3` (4278) — 하드코딩 폴백 */
export const ZOH3_XOR_KEY_FALLBACK = Buffer.from("J/e_j82kj@,n", "ascii");

/** 세션 키 추출 실패 시 순서대로 시도 */
export const FIELD_XOR_KEY_FALLBACKS: Buffer[] = [
  H83B_XOR_KEY_FALLBACK,
  ZOH3_XOR_KEY_FALLBACK,
];

const FIELD_XOR_DECODE_FN =
  /function\s+[A-Za-z0-9]{3,6}\(data\)\s*\{[\s\S]{0,200}?String\.fromCharCode\(([\d,\s]+)\)[\s\S]{0,240}?atob\(data\)/;

function keyFromCharCodes(codes: number[]): Buffer | null {
  if (codes.length < 4) return null;
  return Buffer.from(codes);
}

/**
 * `/st` 페이지 JS에서 필드 XOR 디코더(`h83b`·`Zoh3` 등)의 키를 추출합니다.
 */
export function parseFieldXorKeyFromServicePage(content: string): Buffer | null {
  const match = FIELD_XOR_DECODE_FN.exec(content);
  if (!match) return null;
  const codes = match[1]!
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n >= 0 && n <= 255);
  return keyFromCharCodes(codes);
}

/** @deprecated use parseFieldXorKeyFromServicePage */
export function parseZoh3XorKeyFromServicePage(content: string): Buffer | null {
  return parseFieldXorKeyFromServicePage(content);
}