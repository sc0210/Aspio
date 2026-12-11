/**
 * A ratchet, the English-side twin of noHardcodedStrings: these files have had
 * their copy moved into the bundles and must stay that way.
 *
 * The app defaults to zh-TW, and both import/export dialogs shipped with every
 * heading, button, table header, toast and row error written in English, under
 * a Chinese title. Nothing failed: the key tests only see t() calls, and a
 * literal is not one. A 繁中 reader simply met an English screen.
 *
 * Flags JSX text and title/placeholder/aria-label/alt values with a lowercase
 * word in them, and toast() calls whose message is a string literal. CSV column
 * names ("• Date") stay English on purpose, because the parser matches them, and
 * format hints like "(YYYY/MM/DD)" carry no lowercase word. Add files as they are
 * converted; the list only grows.
 */

import fs from 'fs';
import path from 'path';

const SRC = path.join(__dirname, '../..');

const TRANSLATED = [
  'components/portfolio/ImportExportModal.tsx',
  'components/transactions/TransactionImportExportModal.tsx',
];

// Text between a JSX tag's `>` and the next `<`. Skips `=>` and `->`, and any
// match carrying code (`;`, `=`), which is what TypeScript generics produce.
const JSX_TEXT = /(?<![=-])>([^<>{}]+)</g;
const ATTR = /\b(?:title|placeholder|aria-label|alt)="([^"]+)"/g;
const TOAST = /\btoast(?:\.(?:success|error|loading))?\(\s*(['"`])([^'"`]+)\1/g;
const WORD = /[a-z]{2,}/;

function offenders(src: string): string[] {
  const found: string[] = [];
  for (const m of src.matchAll(JSX_TEXT)) {
    const text = m[1].trim();
    if (!text || /[;=]/.test(text) || text.startsWith('•') || !WORD.test(text)) continue;
    found.push(`text: ${text.replace(/\s+/g, ' ')}`);
  }
  for (const m of src.matchAll(ATTR)) {
    if (WORD.test(m[1])) found.push(`attribute: ${m[1]}`);
  }
  for (const m of src.matchAll(TOAST)) {
    if (WORD.test(m[2])) found.push(`toast: ${m[2]}`);
  }
  return found;
}

describe('translated components hold no English literals', () => {
  it.each(TRANSLATED)('%s', (file) => {
    expect(offenders(fs.readFileSync(path.join(SRC, file), 'utf8'))).toEqual([]);
  });

  it('still recognises a literal, so a broken pattern cannot pass forever', () => {
    expect(
      offenders(`
        <h3>Import Holdings</h3>
        <Icon title="Possible duplicate" />
        toast.success('Holdings exported');
        <span>• Date</span><span>(YYYY/MM/DD)</span>
        const [a, setA] = useState<string[]>([]); const b = 1;
      `)
    ).toEqual([
      'text: Import Holdings',
      'attribute: Possible duplicate',
      'toast: Holdings exported',
    ]);
  });
});
