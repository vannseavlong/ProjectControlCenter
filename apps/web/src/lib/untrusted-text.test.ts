import { expect, it } from "vitest";
import { revealHidden } from "./untrusted-text";

const shown = (text: string) => revealHidden(text).map((part) => part.text).join("");

it("leaves normal text alone, line breaks and tabs included", () => {
  for (const text of ["git commit -m 'x'\n\tnext", "echo សួស្តី 日本 é 👍", "**bold** <b>x</b>"]) {
    expect(revealHidden(text)).toEqual([{ text, escaped: false }]);
  }
  expect(revealHidden("")).toEqual([]);
});

it("shows characters that hide or reorder text", () => {
  expect(revealHidden("rm \u202egnp.exe")).toEqual([
    { text: "rm ", escaped: false },
    { text: "\\u202e", escaped: true },
    { text: "gnp.exe", escaped: false },
  ]);
  for (const code of [0, 0x07, 0x0d, 0x1b, 0xa0, 0xad, 0x200b, 0x200d, 0x2028, 0x2066, 0x2800, 0x3000, 0x3164, 0xfeff]) {
    const hex = code.toString(16).padStart(4, "0");
    expect(shown(`a${String.fromCharCode(code)}b`)).toBe(`a\\u${hex}b`);
  }
  expect(shown("a\u{e0041}b")).toBe("a\\u{e0041}b");
  expect(shown("a\ud800b")).toBe("a\\ud800b");
});

it("tells a real hidden character from the same escape written out", () => {
  expect(revealHidden("\\u202e")).toEqual([{ text: "\\u202e", escaped: false }]);
});
