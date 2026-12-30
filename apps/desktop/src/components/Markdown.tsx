import { memo, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import { shell } from "../lib/shell";

/** The address a link really leads to, unless its text says so already. */
function hostToShow(href: string | undefined, children: ReactNode): string {
  const host = href && URL.canParse(href) ? new URL(href).host : "";
  const text = typeof children === "string" ? children : "";
  const named = URL.canParse(text) ? new URL(text).host : text;
  return !host || named === host ? "" : ` (${host})`;
}

/** Text of an agent. No images, and links open in the browser: neither may load anything into this window. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="answer break-words text-sm leading-relaxed">
      <ReactMarkdown
        disallowedElements={["img"]}
        components={{
          a: ({ href, children }) => (
            <button
              type="button"
              title={href}
              className="text-left text-primary underline underline-offset-2"
              onClick={() => href && void shell.openUrl(href).catch(() => {})}
            >
              {children}
              {hostToShow(href, children)}
            </button>
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});
