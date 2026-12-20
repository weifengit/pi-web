"use client";

import { highlightSegments } from "@/lib/chat-search-match";

/** Renders a snippet with every matched term wrapped in `<mark>`. */
export function ChatSearchText({ text, terms }: { text: string; terms: readonly string[] }) {
  const segments = highlightSegments(text, terms);
  if (segments.length === 0) return <>{text}</>;
  return (
    <>
      {segments.map((segment, index) => (
        segment.match
          ? <mark key={index} className="chat-search-mark">{segment.text}</mark>
          : <span key={index}>{segment.text}</span>
      ))}
    </>
  );
}
