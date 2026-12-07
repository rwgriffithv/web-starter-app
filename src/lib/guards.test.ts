import { describe, expect, it } from "vitest";
import {
  field,
  isArrayOf,
  isBoolean,
  isFiniteNumber,
  isNullableNumber,
  isNullableString,
  isNumberRecord,
  isRecord,
  isString,
} from "./guards";

describe("runtime guards", () => {
  it("accepts plain objects and rejects null, arrays, and primitives", () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord({ a: 1 })).toBe(true);
    expect(isRecord(null)).toBe(false);
    expect(isRecord([])).toBe(false);
    expect(isRecord("x")).toBe(false);
  });

  it("checks primitives strictly", () => {
    expect(isString("")).toBe(true);
    expect(isString(1)).toBe(false);
    expect(isBoolean(false)).toBe(true);
    expect(isBoolean(0)).toBe(false);
  });

  it("rejects non-finite numbers", () => {
    expect(isFiniteNumber(0)).toBe(true);
    expect(isFiniteNumber(-1.5)).toBe(true);
    expect(isFiniteNumber(Number.NaN)).toBe(false);
    expect(isFiniteNumber(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isFiniteNumber("1")).toBe(false);
  });

  it("allows null for nullable values", () => {
    expect(isNullableString(null)).toBe(true);
    expect(isNullableString("x")).toBe(true);
    expect(isNullableString(1)).toBe(false);
    expect(isNullableNumber(null)).toBe(true);
    expect(isNullableNumber(1)).toBe(true);
    expect(isNullableNumber(Number.NaN)).toBe(false);
  });

  it("validates arrays element by element", () => {
    expect(isArrayOf(["a", "b"], isString)).toBe(true);
    expect(isArrayOf(["a", 1], isString)).toBe(false);
    expect(isArrayOf([], isString)).toBe(true);
    expect(isArrayOf("not-an-array", isString)).toBe(false);
  });

  it("validates numeric records", () => {
    expect(isNumberRecord({ a: 1, b: 2 })).toBe(true);
    expect(isNumberRecord({ a: 1, b: "2" })).toBe(false);
    expect(isNumberRecord({ a: Number.NaN })).toBe(false);
    expect(isNumberRecord([])).toBe(false);
  });

  it("reads an untrusted field without asserting the shape", () => {
    expect(field({ a: 1 }, "a")).toBe(1);
    expect(field({}, "a")).toBeUndefined();
  });
});
