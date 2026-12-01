/** Download nel browser dei documenti di una fattura salvata. */
import type { Cliente, Config, Fattura } from '../types';
import { buildFatturaXMLData, righeOrFallback } from './fatturaDocumento';
import { downloadXML, generateFatturaXML, generateFileName } from './xml/generator';

export function downloadFatturaXML(f: Fattura, c: Cliente | undefined, config: Config): { fallback: boolean } {
  const dati = buildFatturaXMLData(f, c, config);
  const xml = generateFatturaXML(dati);
  const progressivo = Math.random().toString(36).substring(2, 7).toUpperCase();
  downloadXML(xml, generateFileName(dati.partitaIva, progressivo, dati.partitaIvaPaese));
  return { fallback: righeOrFallback(f).fallback };
}
