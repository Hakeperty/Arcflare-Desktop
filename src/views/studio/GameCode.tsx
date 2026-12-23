// A plain text editor for the game's files, with each error of the compiler behind the line it is about.

import { useEffect, useMemo, useRef, useState } from "react";
import type { GameProblem } from "../../lib/api";

const LINE = 20; // the line height in .game-code, in pixels

export function GameCode({ name, text, problems, stale, go, onChange }: {
  name: string; text: string; problems: GameProblem[]; stale: boolean;
  /** Put the caret here; a new object each time it is asked for. */
  go: { line: number; column: number } | null;
  onChange: (text: string) => void;
}) {
  const area = useRef<HTMLTextAreaElement>(null);
  const [scroll, setScroll] = useState({ top: 0, left: 0 });
  const leaving = useRef(false); // Escape was pressed: the next Tab moves on instead of indenting
  const lines = useMemo(() => text.split("\n"), [text]);

  useEffect(() => {
    const el = area.current;
    if (!el || !go) return;
    const line = Math.min(go.line, lines.length) - 1;
    const at = lines.slice(0, line).reduce((n, l) => n + l.length + 1, 0) + Math.min(go.column - 1, lines[line].length);
    el.focus();
    el.setSelectionRange(at, at);
    el.scrollTop = Math.max(0, line * LINE - el.clientHeight / 2);
  }, [go]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="game-code">
      <div className="game-gutter" aria-hidden>
        <div style={{ transform: `translateY(${-scroll.top}px)` }}>
          <pre>{lines.map((_, i) => i + 1).join("\n")}</pre>
          {problems.map((p, i) => <i key={i} style={{ top: (p.line - 1) * LINE }} />)}
        </div>
      </div>
      <div className="game-text">
        <div className={`game-errors${stale ? " stale" : ""}`} aria-hidden>
          <div style={{ transform: `translate(${-scroll.left}px, ${-scroll.top}px)` }}>
            {problems.map((p, i) => <div key={i} style={{ top: (p.line - 1) * LINE }}><span>{lines[p.line - 1] ?? ""}</span><em>{p.code} {p.text}</em></div>)}
          </div>
        </div>
        <textarea ref={area} value={text} wrap="off" spellCheck={false} aria-label={`Text of ${name}. Tab indents; Escape and then Tab moves on.`}
          onScroll={(e) => setScroll({ top: e.currentTarget.scrollTop, left: e.currentTarget.scrollLeft })}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Tab" && !e.shiftKey && !leaving.current) {
              e.preventDefault();
              e.currentTarget.setRangeText("  ", e.currentTarget.selectionStart, e.currentTarget.selectionEnd, "end");
              onChange(e.currentTarget.value);
            }
            if (e.key !== "Shift") leaving.current = e.key === "Escape";
          }} />
      </div>
    </div>
  );
}
