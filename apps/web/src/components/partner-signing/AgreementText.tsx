import { parseAgreementBlocks } from '@/src/lib/partner-signing/agreement-blocks';

/** Agreement text as readable headings and numbered clauses. */
export function AgreementText({ text }: { text: string }) {
  return (
    <div className="space-y-3 text-[15px] leading-relaxed">
      {parseAgreementBlocks(text).map((block, i) => {
        if (block.kind === 'heading') {
          return (
            <h3 key={i} className="pt-3 text-base font-semibold first:pt-0">
              {block.text}
            </h3>
          );
        }
        if (block.kind === 'clause') {
          return (
            <div key={i} className="flex gap-3">
              <span className="shrink-0 font-medium tabular-nums">{block.number}.</span>
              <p className="whitespace-pre-line">{block.text}</p>
            </div>
          );
        }
        return (
          <p key={i} className="whitespace-pre-line">
            {block.text}
          </p>
        );
      })}
    </div>
  );
}
