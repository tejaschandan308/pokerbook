// Share/copy with honest outcomes. A cancelled native share sheet is not an
// error; a failure to copy is reported so the UI can show a manual fallback.

export type ShareOutcome = "shared" | "copied" | "cancelled" | "failed";

type ShareNavigator = {
  share?: (data: { text?: string; title?: string; url?: string }) => Promise<void>;
  clipboard?: { writeText?: (text: string) => Promise<void> };
};

type ShareEnv = {
  navigator?: ShareNavigator;
  /** Synchronous last-resort copy (e.g. execCommand). Returns true on success. */
  legacyCopy?: (text: string) => boolean;
};

function isAbort(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error as { name?: string }).name === "AbortError"
  );
}

export async function copyText(text: string, env: ShareEnv = defaultEnv()): Promise<"copied" | "failed"> {
  const writeText = env.navigator?.clipboard?.writeText;
  if (writeText) {
    try {
      await writeText.call(env.navigator!.clipboard, text);
      return "copied";
    } catch {
      // fall through to the legacy path
    }
  }
  try {
    if (env.legacyCopy?.(text)) return "copied";
  } catch {
    // ignore
  }
  return "failed";
}

/**
 * Tries the native share sheet first (when `preferShare`), then the clipboard.
 * Returns "cancelled" if the person dismissed the share sheet.
 */
export async function shareOrCopy(
  { text, title, preferShare = true }: { text: string; title?: string; preferShare?: boolean },
  env: ShareEnv = defaultEnv(),
): Promise<ShareOutcome> {
  const share = env.navigator?.share;
  if (preferShare && share) {
    try {
      await share.call(env.navigator, title ? { title, text } : { text });
      return "shared";
    } catch (error) {
      if (isAbort(error)) return "cancelled";
      // NotAllowedError / unsupported data etc. — try copying instead.
    }
  }
  return copyText(text, env);
}

/** document.execCommand("copy") fallback for older in-app browsers. */
export function legacyCopy(text: string): boolean {
  if (typeof document === "undefined") return false;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.top = "-1000px";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  const previous = document.activeElement as HTMLElement | null;
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  document.body.removeChild(textarea);
  previous?.focus?.();
  return ok;
}

function defaultEnv(): ShareEnv {
  return {
    navigator: typeof navigator === "undefined" ? undefined : (navigator as ShareNavigator),
    legacyCopy,
  };
}
