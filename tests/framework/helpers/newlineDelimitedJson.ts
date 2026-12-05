// Splits a newline-delimited JSON body (one JSON object per line) into its objects, in order.
export function parseNewlineDelimitedJson<T>(body: string): T[] {
  return body
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as T);
}
