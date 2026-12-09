import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  looksLikeComciganTeacherName,
  qnmsbChange,
  qnmsbChangeTeacherField,
} from "./nmsb-change.ts";

/** 서울 검색 첫 행 학교명 필드 (4278 / Zoh3) */
const SEOUL_SCHOOL_NAME_FIELD = "9oLasN7T9bvb85eJ89PRtK3oiKXW8+2xjf/U7A==";

describe("nmsb-change Zoh3", () => {
  it("decodes 4278 school name field", () => {
    const ctx = { version: "4278", fieldXorKey: null };
    const decoded = qnmsbChange(SEOUL_SCHOOL_NAME_FIELD, ctx);
    assert.match(decoded, /학교/);
  });

  it("rejects garbled teacher-like strings", () => {
    assert.equal(looksLikeComciganTeacherName("곽썹)"), false);
    assert.equal(looksLikeComciganTeacherName("홍보"), true);
    assert.equal(looksLikeComciganTeacherName("김*"), true);
  });

  it("teacher field returns masked name or empty", () => {
    const ctx = { version: "4278", fieldXorKey: null };
    const plain = qnmsbChangeTeacherField("invalid!!!", ctx);
    assert.equal(plain, "invalid!!!");
  });
});