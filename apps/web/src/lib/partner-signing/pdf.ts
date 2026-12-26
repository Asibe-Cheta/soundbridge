import { parseAgreementBlocks } from './agreement-blocks';
import { SIGNATURE_ASPECT, type SignatureStrokes } from './signature';

export type PdfSigner = {
  label: string; // "For SoundBridge Live Ltd"
  fullName: string;
  role: string;
  companyName: string;
  signedAt: string; // ISO
  strokes: SignatureStrokes;
};

export type SignedAgreementPdfInput = {
  title: string;
  version: string;
  text: string;
  textHash: string;
  signers: PdfSigner[];
};

export function formatSignedAt(iso: string): string {
  const d = new Date(iso);
  const date = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
  return `${date}, ${time} UTC`;
}

/** The signed copy: the agreement text, then each party's drawn signature, name, role, company and date. */
export async function generateSignedAgreementPdf(input: SignedAgreementPdfInput): Promise<Buffer> {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 18;
  const width = pageW - margin * 2;
  const bottom = pageH - 18;
  let y = margin;

  const ensure = (needed: number) => {
    if (y + needed > bottom) {
      doc.addPage();
      y = margin;
    }
  };
  const write = (text: string, opts: { size: number; bold?: boolean; indent?: number; lineH: number }) => {
    doc.setFont('helvetica', opts.bold ? 'bold' : 'normal');
    doc.setFontSize(opts.size);
    const indent = opts.indent ?? 0;
    for (const line of doc.splitTextToSize(text, width - indent) as string[]) {
      ensure(opts.lineH);
      doc.text(line, margin + indent, y);
      y += opts.lineH;
    }
  };

  write(input.title, { size: 15, bold: true, lineH: 7 });
  doc.setTextColor(90, 90, 90);
  write(`Version ${input.version}`, { size: 9, lineH: 5 });
  doc.setTextColor(0, 0, 0);
  y += 4;

  for (const block of parseAgreementBlocks(input.text)) {
    if (block.kind === 'heading') {
      y += 2;
      write(block.text, { size: 11.5, bold: true, lineH: 6 });
      y += 1;
    } else if (block.kind === 'clause') {
      ensure(5.5);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(10);
      doc.text(`${block.number}.`, margin, y);
      write(block.text, { size: 10, indent: 9, lineH: 5.5 });
      y += 2.5;
    } else {
      write(block.text, { size: 10, lineH: 5.5 });
      y += 2.5;
    }
  }

  y += 6;
  ensure(12);
  write('Signatures', { size: 12, bold: true, lineH: 8 });

  const boxW = 70;
  const boxH = boxW / SIGNATURE_ASPECT;
  for (const signer of input.signers) {
    ensure(boxH + 34);
    write(signer.label, { size: 10, bold: true, lineH: 6 });

    const top = y;
    doc.setDrawColor(200, 200, 200);
    doc.setLineWidth(0.2);
    doc.line(margin, top + boxH, margin + boxW, top + boxH);
    doc.setDrawColor(17, 24, 39);
    doc.setLineWidth(0.45);
    for (const stroke of signer.strokes) {
      for (let i = 1; i < stroke.length; i++) {
        doc.line(
          margin + stroke[i - 1][0] * boxW,
          top + stroke[i - 1][1] * boxH,
          margin + stroke[i][0] * boxW,
          top + stroke[i][1] * boxH,
        );
      }
    }
    y = top + boxH + 5;

    write(`Name: ${signer.fullName}`, { size: 10, lineH: 5.5 });
    write(`Role: ${signer.role}`, { size: 10, lineH: 5.5 });
    write(`Company: ${signer.companyName}`, { size: 10, lineH: 5.5 });
    write(`Signed: ${formatSignedAt(signer.signedAt)}`, { size: 10, lineH: 5.5 });
    y += 6;
  }

  doc.setTextColor(90, 90, 90);
  write(`SHA-256 of the agreement text: ${input.textHash}`, { size: 8, lineH: 4.5 });

  return Buffer.from(doc.output('arraybuffer'));
}
