/**
 * Turns agreement text into display blocks. Used by the signing page, the
 * admin page and the PDF, so all three show the same text that was hashed.
 * Purely for display: the hash is always taken over the raw text.
 */
export type AgreementBlock =
  | { kind: 'heading'; text: string }
  | { kind: 'clause'; number: string; text: string }
  | { kind: 'paragraph'; text: string };

export function normaliseAgreementText(text: string): string {
  return text.replace(/\r\n?/g, '\n').trim();
}

export function parseAgreementBlocks(text: string): AgreementBlock[] {
  return normaliseAgreementText(text)
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block): AgreementBlock => {
      if (block.startsWith('## ')) return { kind: 'heading', text: block.slice(3).trim() };
      const clause = block.match(/^(\d+(?:\.\d+)*)\.\s+([\s\S]+)$/);
      if (clause) return { kind: 'clause', number: clause[1], text: clause[2].trim() };
      return { kind: 'paragraph', text: block };
    });
}
