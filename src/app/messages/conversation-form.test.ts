import { describe, expect, it } from "vitest";
import {
  CONVERSATION_KEY_ERROR,
  CONVERSATION_PROTECTION_ERROR,
  CONVERSATION_SUBJECT_BODY_ERROR,
  codePointLength,
  explicitContentProtection,
  hasLegacyMessageFields,
  isVisibleIdempotencyKey,
  optionalFormString,
  parseConversationContentForm,
  parseMessagePayloadInput,
  parseUsernameList,
  singleFormString,
  validateSubjectBody,
} from "./conversation-form";

function form(entries: Array<[string, string | File]>): FormData {
  const data = new FormData();
  for (const [key, value] of entries) data.append(key, value);
  return data;
}

function validForm(overrides: Array<[string, string | File]> = []): FormData {
  return form([
    ["subject", "Subject"],
    ["body", "Body"],
    ["idempotencyKey", "key-12345678"],
    ["contentProtection", "plaintext"],
    ...overrides,
  ]);
}

describe("conversation content form parsing", () => {
  it("parses content with explicit protection and default kind", () => {
    expect(parseConversationContentForm(validForm())).toEqual({
      ok: true,
      content: {
        kind: "demo_note",
        subject: "Subject",
        body: "Body",
        idempotencyKey: "key-12345678",
        contentProtection: "plaintext",
      },
    });
    for (const protection of ["e2ee", "managed", "plaintext"]) {
      const data = form([
        ["subject", "Subject"],
        ["body", "Body"],
        ["idempotencyKey", "key-12345678"],
        ["contentProtection", protection],
      ]);
      expect(parseConversationContentForm(data)).toMatchObject({
        ok: true,
        content: { contentProtection: protection },
      });
    }
    expect(parseConversationContentForm(validForm(), "custom_kind")).toMatchObject({
      ok: true,
      content: { kind: "custom_kind" },
    });
  });

  it("requires explicit content protection and rejects unknown values", () => {
    for (const protection of [undefined, "", "both", "PLAINTEXT"]) {
      const entries: Array<[string, string | File]> = [
        ["subject", "Subject"],
        ["body", "Body"],
        ["idempotencyKey", "key-12345678"],
      ];
      if (protection !== undefined) entries.push(["contentProtection", protection]);
      expect(parseConversationContentForm(form(entries))).toEqual({
        ok: false,
        error: CONVERSATION_PROTECTION_ERROR,
      });
    }
    expect(explicitContentProtection("managed")).toBe("managed");
    expect(explicitContentProtection("other")).toBeNull();
  });

  it("validates byte bounds and rejects duplicate or file fields", () => {
    for (const entries of [
      [["subject", ""]],
      [["subject", "😀".repeat(51)]],
      [["body", ""]],
      [["body", "a".repeat(16_385)]],
      [["subject", "a"], ["subject", "b"]],
      [["subject", new File(["x"], "subject.txt")]],
      [["body", "a"], ["body", "b"]],
      [["body", new File(["x"], "body.txt")]],
    ] as Array<Array<[string, string | File]>>) {
      expect(parseConversationContentForm(form(entries))).toEqual({
        ok: false,
        error: CONVERSATION_SUBJECT_BODY_ERROR,
      });
    }
    expect(validateSubjectBody("x".repeat(200), "a".repeat(16_384))).toBeNull();
    expect(validateSubjectBody("x".repeat(201), "a")).toBe(CONVERSATION_SUBJECT_BODY_ERROR);
    expect(validateSubjectBody("x", "a".repeat(16_385))).toBe(CONVERSATION_SUBJECT_BODY_ERROR);
    expect(codePointLength("😀a")).toBe(2);
  });

  it("rejects duplicate oversized and invisible idempotency keys", () => {
    for (const key of ["1234567", "x".repeat(129), "key 12345678", "key-12345678\n", " key-12345678", "key-\u0000123"]) {
      expect(isVisibleIdempotencyKey(key), key).toBe(false);
      expect(parseConversationContentForm(validForm([["idempotencyKey", key]]))).toEqual({
        ok: false,
        error: CONVERSATION_KEY_ERROR,
      });
    }
    expect(isVisibleIdempotencyKey("12345678")).toBe(true);
    expect(isVisibleIdempotencyKey("x".repeat(128))).toBe(true);
    expect(
      parseConversationContentForm(
        validForm([["idempotencyKey", "a"], ["idempotencyKey", "b"]]),
      ),
    ).toEqual({ ok: false, error: CONVERSATION_KEY_ERROR });
  });

  it("rejects legacy forwarding/thread fields when present", () => {
    expect(hasLegacyMessageFields(validForm())).toBe(false);
    for (const field of ["forwardToEmail", "notifyByEmail", "threadLabel", "threadScope"]) {
      expect(hasLegacyMessageFields(validForm([[field, "on"]]))).toBe(true);
    }
  });

  it("parses payload inputs and optional form strings strictly", () => {
    expect(parseMessagePayloadInput({ subject: "S", body: "B" })).toEqual({
      kind: "demo_note",
      subject: "S",
      body: "B",
    });
    expect(optionalFormString(validForm(), "contentProtection")).toEqual({
      ok: true,
      value: "plaintext",
    });
    expect(optionalFormString(validForm(), "missing")).toEqual({ ok: true });
    expect(
      optionalFormString(validForm([["x", "a"], ["x", "b"]]), "x"),
    ).toEqual({ ok: false });
    expect(optionalFormString(validForm([["x", new File(["x"], "x.txt")]]), "x")).toEqual({
      ok: false,
    });
  });
});

describe("form field and username helpers", () => {
  it("reads single visible fields and rejects duplicates or files", () => {
    expect(singleFormString(validForm(), "subject")).toBe("Subject");
    expect(singleFormString(validForm([["subject", "Other"]]), "subject")).toBeNull();
    expect(singleFormString(validForm([["body", new File(["x"], "body.txt")]]), "body")).toBeNull();
    expect(singleFormString(validForm(), "missing")).toBeNull();
  });

  it("splits bounded username lists on whitespace and commas", () => {
    expect(parseUsernameList(" alice , bob\n carol\t")).toEqual(["alice", "bob", "carol"]);
    expect(parseUsernameList(" , \n ")).toEqual([]);
    expect(parseUsernameList("")).toEqual([]);
  });
});
