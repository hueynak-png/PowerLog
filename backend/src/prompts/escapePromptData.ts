/**
 * Escapes XML-like delimiter characters and unsafe control bytes in user-supplied
 * strings before interpolating them into LLM prompts.
 */
export const escapePromptData = (value: string, maxLength?: number): string => {
  const cleaned = value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .trim();

  if (typeof maxLength === 'number' && maxLength > 0 && cleaned.length > maxLength) {
    return cleaned.slice(0, maxLength);
  }
  return cleaned;
};

/**
 * Escapes `<` and `>` inside serialized JSON blocks embedded inside XML prompt tags
 * without altering standard JSON payloads that do not contain angle brackets.
 */
export const escapeJsonForPromptTag = (value: unknown): string =>
  JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
