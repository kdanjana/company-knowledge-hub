/** Word-by-word comparison of two short quotes, used only to highlight what differs (display only).
 * Also a line-by-line comparison of two document versions (diffLines). */

export interface DiffPart {
  text: string;
  changed: boolean;
}

// Quotes longer than this (words x words) are shown without highlights, to keep the comparison fast.
const MAX_CELLS = 200000;

const isSpace = (token: string) => /^\s+$/.test(token);

/** Splits text into words and the spaces between them, so it can be put back together exactly. */
function tokenize(text: string): string[] {
  return text.split(/(\s+)/).filter((t) => t !== "");
}

/** Marks which words of x and y belong to their longest common sequence (compared ignoring case). */
function commonWords(x: string[], y: string[]): [boolean[], boolean[]] {
  const n = x.length;
  const m = y.length;
  const len = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      len[i][j] = x[i] === y[j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
    }
  }
  const inX = new Array<boolean>(n).fill(false);
  const inY = new Array<boolean>(m).fill(false);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) {
      inX[i] = true;
      inY[j] = true;
      i++;
      j++;
    } else if (len[i + 1][j] >= len[i][j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  return [inX, inY];
}

/** Rebuilds the text as parts; a space between two changed words is changed too, so a highlight is one block. */
function toParts(tokens: string[], wordIsCommon: boolean[]): DiffPart[] {
  const changed: boolean[] = [];
  let w = 0;
  for (const token of tokens) changed.push(isSpace(token) ? false : !wordIsCommon[w++]);
  for (let k = 1; k < tokens.length - 1; k++) {
    if (isSpace(tokens[k]) && changed[k - 1] && changed[k + 1]) changed[k] = true;
  }

  const parts: DiffPart[] = [];
  tokens.forEach((text, k) => {
    const last = parts[parts.length - 1];
    if (last && last.changed === changed[k]) last.text += text;
    else parts.push({ text, changed: changed[k] });
  });
  return parts;
}

const unchanged = (text: string): DiffPart[] => [{ text, changed: false }];

export interface LineDiff {
  kind: "same" | "removed" | "added";
  text: string;
}

// Documents longer than this (lines x lines) are shown as "all removed, all added", to keep the comparison fast.
const MAX_LINE_CELLS = 1000000;

/** Line-by-line comparison of two whole documents (old version -> new version), for the approval view. */
export function diffLines(oldText: string, newText: string): LineDiff[] {
  const x = oldText.replace(/\r\n/g, "\n").split("\n");
  const y = newText.replace(/\r\n/g, "\n").split("\n");
  if (x.length * y.length > MAX_LINE_CELLS) {
    return [...x.map((text) => ({ kind: "removed" as const, text })), ...y.map((text) => ({ kind: "added" as const, text }))];
  }
  const n = x.length;
  const m = y.length;
  const len = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      len[i][j] = x[i] === y[j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
    }
  }
  const rows: LineDiff[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) {
      rows.push({ kind: "same", text: x[i] });
      i++;
      j++;
    } else if (len[i + 1][j] >= len[i][j + 1]) {
      rows.push({ kind: "removed", text: x[i++] });
    } else {
      rows.push({ kind: "added", text: y[j++] });
    }
  }
  while (i < n) rows.push({ kind: "removed", text: x[i++] });
  while (j < m) rows.push({ kind: "added", text: y[j++] });
  return rows;
}

export function diffWords(a: string, b: string): { a: DiffPart[]; b: DiffPart[] } {
  const tokensA = tokenize(a);
  const tokensB = tokenize(b);
  const wordsA = tokensA.filter((t) => !isSpace(t)).map((t) => t.toLowerCase());
  const wordsB = tokensB.filter((t) => !isSpace(t)).map((t) => t.toLowerCase());

  if (wordsA.length * wordsB.length > MAX_CELLS) return { a: unchanged(a), b: unchanged(b) };

  const [commonA, commonB] = commonWords(wordsA, wordsB);
  // Nothing in common: highlighting everything would only be noise.
  if (!commonA.some(Boolean)) return { a: unchanged(a), b: unchanged(b) };

  return { a: toParts(tokensA, commonA), b: toParts(tokensB, commonB) };
}
