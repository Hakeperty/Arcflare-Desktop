// The parts of a chat that need no screen: attached files, search, and saving as Markdown.

import type { ChatMessage } from "./api";

export type ChatFile = { name: string; text: string };
type Turn = ChatMessage & { files?: ChatFile[] };

/** Per message. A model that fits a home GPU reads far less than this at once. */
export const MAX_FILE_CHARS = 200_000;

/** Code fences longer than any run of backticks inside, so a file cannot end its own block. */
function fenced(f: ChatFile): string {
  const fence = "`".repeat([...f.text.matchAll(/`+/g)].reduce((n, m) => Math.max(n, m[0].length), 2) + 1);
  return `File: ${f.name}\n${fence}\n${f.text.replace(/\n$/, "")}\n${fence}`;
}

/** What the model is sent for a message: its files first, then what was typed. */
export function withFiles(t: Turn): string {
  return [...(t.files ?? []).map(fenced), t.content].filter(Boolean).join("\n\n");
}

/** A file's text. What is not UTF-8 is read as Windows-1252, which older Windows programs still write. */
export function decode(bytes: ArrayBuffer): string {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return new TextDecoder("windows-1252").decode(bytes); }
}

/** Why these files cannot be attached, or null. */
export function fileProblem(files: ChatFile[]): string | null {
  const binary = files.find((f) => /[\0-\x08\x0e-\x1a]/.test(f.text));
  if (binary) return `${binary.name} is not a text file. The chat reads text and code only.`;
  if (files.reduce((n, f) => n + f.text.length, 0) > MAX_FILE_CHARS) return "That is too much text for one message: the limit is 200,000 characters.";
  return null;
}

export function matches(c: { title: string; turns: Turn[] }, query: string): boolean {
  const q = query.trim().toLowerCase();
  return !q || c.title.toLowerCase().includes(q) || c.turns.some((t) => t.content.toLowerCase().includes(q) || t.files?.some((f) => f.name.toLowerCase().includes(q)));
}

export function toMarkdown(c: { title: string; turns: Turn[] }): string {
  return `# ${c.title}\n\n` + c.turns.map((t) => `## ${t.role === "user" ? "You" : "Model"}\n\n${withFiles(t)}\n`).join("\n");
}
