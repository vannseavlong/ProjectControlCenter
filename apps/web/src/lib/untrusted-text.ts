export interface TextPart {
  text: string;
  /** `text` is an escape such as `\u202e`, in place of a character that can't be seen. */
  escaped: boolean;
}

/** Everything that draws nothing, looks like a normal space, or changes the order of the text around it. */
const HIDDEN = /(?![ \n\t])[\p{Cc}\p{Cf}\p{Cs}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/gu;

function escapeCharacter(character: string): string {
  const hex = character.codePointAt(0)!.toString(16);
  return hex.length > 4 ? `\\u{${hex}}` : `\\u${hex.padStart(4, "0")}`;
}

/**
 * Splits text so its hidden characters can be shown, and told apart from an escape the text itself
 * contains. An agent writes this text, and the owner must see what would really run.
 */
export function revealHidden(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let end = 0;
  for (const match of text.matchAll(HIDDEN)) {
    if (match.index > end) parts.push({ text: text.slice(end, match.index), escaped: false });
    parts.push({ text: escapeCharacter(match[0]), escaped: true });
    end = match.index + match[0].length;
  }
  if (end < text.length) parts.push({ text: text.slice(end), escaped: false });
  return parts;
}
