declare module 'pdf-parse' {
  interface PdfResult {
    numpages: number;
    numrender: number;
    info: Record<string, unknown>;
    metadata: unknown;
    text: string;
    version: string;
  }
  function pdfParse(dataBuffer: Buffer): Promise<PdfResult>;
  export = pdfParse;
}
