// The lab's tokenizer: a token is a whitespace-separated word.
// prompt_tokens = sum over messages of (words in content + 3 for the role overhead).
export function words(text: string): string[] {
  return text.trim().split(/\s+/).filter((w) => w.length > 0);
}

export function countTokens(text: string): number {
  return words(text).length;
}

export const MESSAGE_OVERHEAD_TOKENS = 3;

export function countPromptTokens(messages: { content: string }[]): number {
  return messages.reduce((sum, m) => sum + countTokens(m.content) + MESSAGE_OVERHEAD_TOKENS, 0);
}
