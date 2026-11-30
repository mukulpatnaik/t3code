import { useLayoutEffect, useRef } from "react";

/**
 * Text at work, such as a running thread's title: a band sweeps the characters and each one
 * brightens and grows a little as it passes (index.css, shimmer-text). Only opacity and transform
 * animate. The caller pauses it offscreen with observeVisibleAnimation on an ancestor. Assistive
 * technology reads the plain text once.
 */
export function ShimmerText({ text }: { text: string }) {
  const root = useRef<HTMLSpanElement>(null);
  const origin = useRef<number | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Characters added as the text changes start on their own clock, so every running one is moved onto the label's start time.
  useLayoutEffect(() => {
    if (!root.current) return;
    origin.current ??= Number(document.timeline.currentTime ?? 0);
    for (const char of root.current.querySelectorAll<HTMLElement>(".shimmer-text-char")) {
      for (const animation of char.getAnimations()) {
        if (animation.playState === "running" && animation.startTime !== origin.current) {
          animation.startTime = origin.current;
        }
      }
    }
  });
  const { pieces, count } = shimmerPieces(text);
  return (
    <span
      ref={root}
      className="shimmer-text"
      style={{ ["--shimmer-count" as string]: Math.max(1, count) }}
    >
      <span className="sr-only">{text}</span>
      <span aria-hidden>
        {pieces.map((piece) =>
          piece.chars === null ? (
            piece.text
          ) : (
            <span key={piece.start} className="shimmer-text-word">
              {piece.chars.map(({ char, position }) => (
                <span
                  key={position}
                  className="shimmer-text-char"
                  style={{ ["--shimmer-index" as string]: position }}
                >
                  {char}
                </span>
              ))}
            </span>
          ),
        )}
      </span>
    </span>
  );
}

/** Words with each character's position in the text, so the band reaches them in order. */
function shimmerPieces(text: string) {
  let count = 0;
  const pieces = text.split(/(\s+)/).map((piece, offset) => {
    if (/^\s+$/.test(piece) || piece === "") return { text: piece, start: -offset, chars: null };
    const start = count;
    const chars = Array.from(piece, (char, index) => ({ char, position: start + index }));
    count += chars.length;
    return { text: piece, start, chars };
  });
  return { pieces, count };
}
