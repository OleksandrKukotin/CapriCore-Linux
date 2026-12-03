// SPDX-License-Identifier: GPL-3.0-only
// Text to Kokoro tokens through the system espeak-ng binary.
//
// Kokoro was trained on phonemes from the Python `phonemizer` package
// (espeak backend, IPA with stress marks, punctuation preserved), so this
// reproduces what kokoro-onnx feeds the model: the text is cut at punctuation,
// each chunk is phonemized on its own, words joined by quotes or brackets are
// phonemized together, and the marks are put back between the chunks.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

// phonemizer's default marks. Quotes and brackets do not end a clause, so the
// words on both sides of them are phonemized in context.
const MARKS = ';:,.!?¡¿—…"«»“”(){}[]';
const INLINE_MARKS = '"«»“”‘’„‹›()[]{}';
const escape = (marks) => marks.replace(/[\\\]^-]/g, '\\$&');
const OTHERS = [...MARKS].filter((mark) => !',.'.includes(mark)).join('');
// "," and "." between two digits are decimal separators, not punctuation.
const MARKS_RE = new RegExp(
  `(\\s*(?:[${escape(OTHERS)}]|(?<![0-9])[,.]|[,.](?![0-9]))+\\s*)+`,
  'gu',
);

export const KOKORO_MAX_TOKENS = 510;

/** Splits text into chunks to phonemize and, in order, chunk indices and marks. */
export function splitPunctuation(text) {
  const chunks = [];
  const parts = [];
  let cursor = 0;
  for (const match of text.matchAll(MARKS_RE)) {
    if (match.index > cursor) {
      parts.push(chunks.length);
      chunks.push(text.slice(cursor, match.index));
    }
    parts.push(match[0]);
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) {
    parts.push(chunks.length);
    chunks.push(text.slice(cursor));
  }
  return { chunks, parts };
}

const isInline = (mark) => [...mark.trim()].every((char) => INLINE_MARKS.includes(char));

/** Groups of consecutive chunks separated only by quotes or brackets. */
export function inlineGroups(parts) {
  const groups = [];
  let group = [];
  parts.forEach((part, index) => {
    if (typeof part !== 'number') return;
    if (
      group.length &&
      index >= 2 &&
      parts[index - 2] === group.at(-1) &&
      isInline(parts[index - 1])
    )
      group.push(part);
    else {
      if (group.length > 1) groups.push(group);
      group = [part];
    }
  });
  if (group.length > 1) groups.push(group);
  return groups;
}

const words = (text) => text.split(' ').filter(Boolean);

/** phonemizer's per-line cleanup of espeak output, ending with a word separator. */
function cleanLine(line) {
  line = line
    .trim()
    .replace(/\n/g, ' ')
    .replaceAll('  ', ' ')
    .replace(/_+/g, '_')
    .replaceAll('_ ', ' ');
  if (!line) return '';
  return (
    line
      .split(' ')
      .map((word) => word.trim().replaceAll('_', ''))
      .join(' ') + ' '
  );
}

/** Cuts a group phonemized as a whole back into one piece per chunk, or null. */
function splitContext(chunks, group, phonemized) {
  const counts = group.map((chunk) => words(chunks[chunk]).length);
  if (counts.some((count) => !count) || words(phonemized).length !== counts.reduce((a, b) => a + b))
    return null;
  const starts = new Set();
  counts.slice(0, -1).reduce((sum, count) => (starts.add(sum + count), sum + count), 0);
  const pieces = phonemized.split(' ');
  const cuts = [0];
  let seen = 0;
  pieces.forEach((piece, index) => {
    if (!piece) return;
    if (starts.has(seen)) cuts.push(index);
    seen++;
  });
  cuts.push(pieces.length);
  return cuts.slice(1).map((end, index) => pieces.slice(cuts[index], end).join(' '));
}

/** Puts the marks back between the phonemized chunks. */
export function restorePunctuation(phonemes, parts) {
  let text = '';
  let mark = null;
  for (const part of parts) {
    if (typeof part === 'string') {
      if (text.endsWith(' ')) text = text.slice(0, -1);
      mark = part;
      text += mark;
    } else if (phonemes[part]) {
      text += phonemes[part];
      mark = null;
    }
  }
  if (mark !== null && !mark.endsWith(' ')) text += ' ';
  return text;
}

async function espeakLines(executable, dialect, lines, signal) {
  const command = run(executable, ['-q', '--ipa', '-v', dialect], {
    encoding: 'utf8',
    signal,
    timeout: 10000,
    maxBuffer: 1024 * 1024,
    env: { LANG: 'C.UTF-8' },
  });
  command.child.stdin.on('error', () => {});
  // espeak-ng reads stdin one line at a time and prints one line per input
  // line, so every chunk goes through a single process.
  command.child.stdin.end(lines.map((line) => line.replace(/\s+/g, ' ')).join('\n') + '\n');
  return (await command).stdout.split('\n').slice(0, lines.length);
}

/** IPA phonemes for `text`, as kokoro-onnx would produce them. */
export async function phonemize(text, { executable, dialect = 'en-us', vocab, signal }) {
  const { chunks, parts } = splitPunctuation(text.trim());
  const groups = inlineGroups(parts);
  const lines = [
    ...chunks,
    ...groups.map((group) => group.map((chunk) => chunks[chunk]).join(' ')),
  ];
  const output = lines.length ? await espeakLines(executable, dialect, lines, signal) : [];
  if (output.length !== lines.length)
    throw new Error('espeak-ng returned an unexpected line count.');
  const phonemes = output.slice(0, chunks.length).map(cleanLine);
  groups.forEach((group, index) => {
    const pieces = splitContext(
      chunks,
      group,
      output[chunks.length + index].trim() && cleanLine(output[chunks.length + index]),
    );
    if (pieces) group.forEach((chunk, at) => (phonemes[chunk] = pieces[at]));
  });
  const restored = restorePunctuation(phonemes, parts);
  return [...restored]
    .filter((char) => Object.hasOwn(vocab, char))
    .join('')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .join(' ');
}

/** Token ids for phonemes, dropping symbols outside the vocabulary. */
export function tokenize(phonemes, vocab) {
  const tokens = [];
  for (const char of phonemes) if (Object.hasOwn(vocab, char)) tokens.push(vocab[char]);
  return tokens;
}

const SENTENCE_MARKS = '.!?…';
const CLAUSE_MARKS = ',;:';
// Least to most disruptive place to cut; a mark stays with the text before it.
const BOUNDARIES = [
  new RegExp(`(?<=[${escape(SENTENCE_MARKS)}])\\s+`, 'u'),
  new RegExp(`(?<=[${escape(CLAUSE_MARKS)}])\\s+`, 'u'),
  /\s+/u,
];

function* atoms(phonemes, limit, level = 0) {
  if ([...phonemes].length <= limit) {
    if (phonemes) yield phonemes;
    return;
  }
  for (let index = level; index < BOUNDARIES.length; index++) {
    const pieces = phonemes.split(BOUNDARIES[index]);
    if (pieces.length > 1) {
      for (const piece of pieces) yield* atoms(piece.trim(), limit, index + 1);
      return;
    }
  }
  const chars = [...phonemes];
  for (let start = 0; start < chars.length; start += limit)
    yield chars.slice(start, start + limit).join('');
}

function pack(lengths, limit) {
  const batches = [];
  let start = 0;
  let size = 0;
  lengths.forEach((length, index) => {
    const candidate = index === start ? length : size + 1 + length;
    if (candidate > limit && index > start) {
      batches.push([start, index]);
      start = index;
      size = length;
    } else size = candidate;
  });
  if (lengths.length) batches.push([start, lengths.length]);
  return batches;
}

/**
 * Splits phonemes into batches of at most `limit` symbols, cutting at
 * sentences, then clauses, then words. Batches are balanced in length,
 * because a short last batch is spoken at a different rate and loudness.
 */
export function splitPhonemes(phonemes, limit = KOKORO_MAX_TOKENS) {
  const pieces = [...atoms(phonemes.trim(), limit)];
  if (!pieces.length) return [];
  const lengths = pieces.map((piece) => [...piece].length);
  const fewest = pack(lengths, limit).length;
  let low = Math.max(...lengths);
  let high = limit;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (pack(lengths, middle).length <= fewest) high = middle;
    else low = middle + 1;
  }
  return pack(lengths, low).map(([start, end]) => pieces.slice(start, end).join(' '));
}

/** Seconds of silence after a batch ending with this text. */
export function pauseAfter(phonemes, sentence = 0.25, clause = 0.1) {
  const mark = phonemes.trimEnd().slice(-1);
  if (SENTENCE_MARKS.includes(mark)) return sentence;
  if (CLAUSE_MARKS.includes(mark)) return clause;
  return 0;
}
