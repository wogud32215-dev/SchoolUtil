import type { ServiceProtocol } from "./service-protocol";

/** 필드 XOR 복호화 컨텍스트 (버전 + 세션에서 추출한 Zoh3 키) */
export type ComciganFieldDecodeContext = {
  version?: string | null;
  fieldXorKey?: Buffer | null;
};

export function fieldDecodeContext(
  protocol?: Pick<ServiceProtocol, "version" | "fieldXorKey"> | null,
): ComciganFieldDecodeContext {
  return {
    version: protocol?.version ?? null,
    fieldXorKey: protocol?.fieldXorKey ?? null,
  };
}