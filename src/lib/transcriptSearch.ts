import type { TranscriptWord } from '../shared/types';

export interface TranscriptSearchIndex {
  text: string;
  wordStarts: number[];
  wordEnds: number[];
}

export interface TranscriptSearchMatch {
  startWord: number;
  endWord: number;
  start: number;
  end: number;
  text: string;
}

const searchIndexes = new WeakMap<readonly TranscriptWord[], TranscriptSearchIndex>();

export function normalizeSearchText(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase().replace(/\s+/gu, ' ').trim();
}

export function transcriptSearchIndex(words: readonly TranscriptWord[]): TranscriptSearchIndex {
  const cached = searchIndexes.get(words);
  if (cached) return cached;
  const wordStarts: number[] = [];
  const wordEnds: number[] = [];
  let text = '';
  for (const word of words) {
    if (text) text += ' ';
    wordStarts.push(text.length);
    text += normalizeSearchText(word.correctedText ?? word.text);
    wordEnds.push(text.length);
  }
  const index = { text, wordStarts, wordEnds };
  searchIndexes.set(words, index);
  return index;
}

function containingWord(starts: readonly number[], ends: readonly number[], offset: number): number {
  let low = 0; let high = starts.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (ends[middle] <= offset) low = middle + 1;
    else high = middle;
  }
  return Math.min(starts.length - 1, low);
}

export function searchTranscript(words: readonly TranscriptWord[], query: string): TranscriptSearchMatch[] {
  const needle = normalizeSearchText(query);
  if (!needle || !words.length) return [];
  const index = transcriptSearchIndex(words);
  const matches: TranscriptSearchMatch[] = [];
  let offset = 0;
  while (offset <= index.text.length - needle.length) {
    const found = index.text.indexOf(needle, offset);
    if (found < 0) break;
    const startWord = containingWord(index.wordStarts, index.wordEnds, found);
    const endWord = containingWord(index.wordStarts, index.wordEnds, found + needle.length - 1);
    const selected = words.slice(startWord, endWord + 1);
    matches.push({
      startWord,
      endWord,
      start: words[startWord].start,
      end: words[endWord].end,
      text: selected.map((word) => word.correctedText ?? word.text).join(' ')
    });
    offset = found + Math.max(1, needle.length);
  }
  return matches;
}
