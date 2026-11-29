"use client";

import { useRef, useState, type FormEvent, type ReactNode } from "react";
import styles from "./Chat.module.css";

interface Citation {
  source: string;
  heading: string;
}

interface ToolCall {
  name: string;
  isError: boolean;
  summary: string;
}

interface Message {
  role: "user" | "assistant";
  content: string;
  citations?: Citation[];
  toolCalls?: ToolCall[];
  noAnswer?: boolean;
  error?: boolean;
}

const SUGGESTIONS = [
  "How long can a member freeze their membership, and what does it cost?",
  "What classes are on at Riverside on Tuesday?",
  "What are the opening hours on 26 December?",
  "The cable on machine 14 at Docklands is fraying. Please log a task for facilities.",
];

const CITATION = /\[([\w.-]+\.(?:md|json))(?:\s*>\s*([^\]]+))?\]/g;

/** Turns **bold** spans into <strong>. The answers use no other markdown that needs rendering. */
function renderBold(text: string, keyPrefix: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
    part.startsWith("**") && part.endsWith("**") && part.length > 4 ? (
      <strong key={`${keyPrefix}-${i}`}>{part.slice(2, -2)}</strong>
    ) : (
      part
    ),
  );
}

/** Renders answer text with [file.md > Heading] citations shown as tags. */
function renderAnswer(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(CITATION)) {
    if (match.index > last) nodes.push(...renderBold(text.slice(last, match.index), `t${last}`));
    nodes.push(
      <span key={match.index} className={styles.cite} title={match[2] ? `${match[1]} > ${match[2]}` : match[1]}>
        {match[1]}
      </span>,
    );
    last = match.index + match[0].length;
  }
  if (last < text.length) nodes.push(...renderBold(text.slice(last), `t${last}`));
  return nodes;
}

export default function Chat() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  async function send(text: string) {
    const content = text.trim();
    if (!content || loading) return;
    const history = [...messages.filter((m) => !m.error), { role: "user" as const, content }];
    setMessages([...messages, { role: "user", content }]);
    setInput("");
    setLoading(true);
    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages: history.map(({ role, content }) => ({ role, content })) }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const reference = data.requestId ? ` (ref ${String(data.requestId).slice(0, 8)})` : "";
        throw new Error((data.error ?? "The assistant is unavailable right now.") + reference);
      }
      setMessages((m) => [
        ...m,
        { role: "assistant", content: data.answer, citations: data.citations, toolCalls: data.toolCalls, noAnswer: data.noAnswer },
      ]);
    } catch (error) {
      const message = error instanceof Error && error.message !== "Failed to fetch" ? error.message : "Could not reach the server. Check your connection and try again.";
      setMessages((m) => [...m, { role: "assistant", content: message, error: true }]);
    } finally {
      setLoading(false);
      setTimeout(() => endRef.current?.scrollIntoView({ behavior: "smooth" }), 50);
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void send(input);
  }

  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <h1>Northside Fitness Group</h1>
        <p>Staff assistant. Answers come from internal documents, with sources.</p>
      </header>

      <div className={styles.log} aria-live="polite">
        {messages.length === 0 && (
          <div className={styles.empty}>
            <p>Try one of these:</p>
            <div className={styles.suggestions}>
              {SUGGESTIONS.map((s) => (
                <button key={s} type="button" onClick={() => void send(s)} disabled={loading}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((m, i) => (
          <div key={i} className={`${styles.message} ${styles[m.role]} ${m.error ? styles.error : ""}`}>
            <div className={styles.bubble}>{m.role === "assistant" && !m.error ? renderAnswer(m.content) : m.content}</div>
            {m.toolCalls?.some((t) => t.name === "create_staff_task" && !t.isError) && (
              <div className={styles.action}>Task created</div>
            )}
            {m.citations && m.citations.length > 0 && (
              <ul className={styles.sources}>
                {m.citations.map((c) => (
                  <li key={`${c.source}-${c.heading}`}>
                    <strong>{c.source}</strong>
                    {c.heading && <> &rsaquo; {c.heading}</>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
        {loading && <div className={`${styles.message} ${styles.assistant}`}><div className={styles.bubble}>Checking the docs...</div></div>}
        <div ref={endRef} />
      </div>

      <form className={styles.composer} onSubmit={onSubmit}>
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask about a policy, price, procedure or class..."
          maxLength={4000}
          aria-label="Message"
        />
        <button type="submit" disabled={loading || !input.trim()}>
          Send
        </button>
      </form>
    </div>
  );
}
