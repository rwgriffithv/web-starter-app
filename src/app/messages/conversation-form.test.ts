import { describe, expect, it } from "vitest";
import {
  CONVERSATION_FORWARD_ERROR,
  CONVERSATION_KEY_ERROR,
  CONVERSATION_SUBJECT_BODY_ERROR,
  codePointLength,
  formStrings,
  isVisibleIdempotencyKey,
  newConversationIdempotencyKey,
  parseConversationContentForm,
  parseUsernameList,
  singleFormString,
} from "./conversation-form";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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
    ...overrides,
  ]);
}

describe("conversation content form parsing", () => {
  it("parses valid content with default kind and optional forwarding", () => {
    expect(parseConversationContentForm(validForm())).toEqual({
      ok: true,
      content: {
        kind: "demo_note",
        subject: "Subject",
        body: "Body",
        idempotencyKey: "key-12345678",
        forwardToEmail: false,
      },
    });
    for (const [value, expected] of [
      ["on", true],
      ["true", true],
      ["false", false],
      ["", false],
    ] as const) {
      expect(
        parseConversationContentForm(validForm([["forwardToEmail", value]])),
      ).toEqual({
        ok: true,
        content: {
          kind: "demo_note",
          subject: "Subject",
          body: "Body",
          idempotencyKey: "key-12345678",
          forwardToEmail: expected,
        },
      });
    }
    expect(
      parseConversationContentForm(validForm(), "custom_kind"),
    ).toMatchObject({ ok: true, content: { kind: "custom_kind" } });
  });

  it("validates code-point subject and body limits strictly", () => {
    for (const entries of [
      [["subject", ""]],
      [["subject", "😀".repeat(201)]],
      [["body", ""]],
      [["body", "a".repeat(65_537)]],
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
    expect(
      parseConversationContentForm(
        form([
          ["subject", "😀".repeat(200)],
          ["body", "a".repeat(65_536)],
          ["idempotencyKey", "key-12345678"],
        ]),
      ).ok,
    ).toBe(true);
    expect(codePointLength("😀a")).toBe(2);
  });

  it("validates visible idempotency keys", () => {
    for (const key of [
      "1234567",
      "x".repeat(129),
      "key 12345678",
      "key-12345678\n",
      " key-12345678",
      "key-\u0000123",
    ]) {
      expect(isVisibleIdempotencyKey(key), key).toBe(false);
      expect(
        parseConversationContentForm(validForm([["idempotencyKey", key]])),
      ).toEqual({ ok: false, error: CONVERSATION_KEY_ERROR });
    }
    expect(isVisibleIdempotencyKey("12345678")).toBe(true);
    expect(isVisibleIdempotencyKey("x".repeat(128))).toBe(true);
    expect(
      parseConversationContentForm(
        form([
          ["subject", "Subject"],
          ["body", "Body"],
          ["idempotencyKey", "x".repeat(128)],
        ]),
      ).ok,
    ).toBe(true);
    expect(
      parseConversationContentForm(
        form([
          ["subject", "Subject"],
          ["body", "Body"],
          ["idempotencyKey", "key-12345678"],
          ["idempotencyKey", "key-12345679"],
        ]),
      ),
    ).toEqual({ ok: false, error: CONVERSATION_KEY_ERROR });
  });

  it("rejects duplicate or invalid forwarding fields", () => {
    for (const entries of [
      [["forwardToEmail", "on"], ["forwardToEmail", "on"]],
      [["forwardToEmail", "yes"]],
      [["forwardToEmail", "1"]],
      [["forwardToEmail", new File(["x"], "forward.txt")]],
    ] as Array<Array<[string, string | File]>>) {
      expect(parseConversationContentForm(validForm(entries))).toEqual({
        ok: false,
        error: CONVERSATION_FORWARD_ERROR,
      });
    }
  });
});

describe("form field and username helpers", () => {
  it("reads single visible fields and rejects duplicates or files", () => {
    expect(singleFormString(validForm(), "subject")).toBe("Subject");
    expect(singleFormString(validForm([["subject", "Other"]]), "subject")).toBeNull();
    expect(
      singleFormString(validForm([["body", new File(["x"], "body.txt")]]), "body"),
    ).toBeNull();
    expect(singleFormString(validForm(), "missing")).toBeNull();
    expect(formStrings(validForm([["tag", "a"], ["tag", "b"]]), "tag")).toEqual(["a", "b"]);
    expect(
      formStrings(validForm([["tag", "a"], ["tag", new File(["x"], "t.txt")]]), "tag"),
    ).toEqual([]);
    expect(formStrings(validForm(), "missing")).toEqual([]);
  });

  it("splits bounded username lists on whitespace and commas", () => {
    expect(parseUsernameList(" alice , bob\n carol\t")).toEqual(["alice", "bob", "carol"]);
    expect(parseUsernameList(" , \n ")).toEqual([]);
    expect(parseUsernameList("")).toEqual([]);
  });

  it("generates UUID idempotency keys", () => {
    expect(newConversationIdempotencyKey()).toMatch(UUID_PATTERN);
  });
});
