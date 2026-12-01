import type { RiepilogoMonetarioXml } from '../../types';
import { figlioXml, figliXml, formatoImportoXml, testoXmlUnivoco } from './cedenteFromXml';

function centesimi(parent: Element | undefined, nome: string): number | undefined {
  const testo = testoXmlUnivoco(parent, nome);
  return testo && formatoImportoXml.test(testo) ? Number(testo.replace('.', '')) : undefined;
}

export function riepilogoMonetarioDaXml(corpo: Element): RiepilogoMonetarioXml | undefined {
  const documento = figlioXml(figlioXml(corpo, 'DatiGenerali'), 'DatiGeneraliDocumento');
  const divisa = testoXmlUnivoco(documento, 'Divisa');
  if (!divisa || !/^[A-Z]{3}$/.test(divisa)) return;

  const riepiloghi = figliXml(figlioXml(corpo, 'DatiBeniServizi'), 'DatiRiepilogo');
  let imponibile = 0;
  let imposta = 0;
  const completo = riepiloghi.length > 0 && riepiloghi.every(r => {
    const base = centesimi(r, 'ImponibileImporto');
    const iva = centesimi(r, 'Imposta');
    if (base === undefined || iva === undefined) return false;
    imponibile += base;
    imposta += iva;
    return true;
  });
  const arrotondamento = centesimi(documento, 'Arrotondamento');
  const bollo = centesimi(figlioXml(documento, 'DatiBollo'), 'ImportoBollo');
  // Il bollo è esposto separatamente: non assumere che sia fuori dall'imponibile.
  const totale = centesimi(documento, 'ImportoTotaleDocumento') ??
    (completo ? imponibile + imposta + (arrotondamento ?? 0) : undefined);
  if (totale === undefined && arrotondamento === undefined && bollo === undefined) return;
  return {
    divisa,
    ...(totale !== undefined ? { totale: totale / 100 } : {}),
    ...(completo ? { imponibile: imponibile / 100, imposta: imposta / 100 } : {}),
    ...(arrotondamento !== undefined ? { arrotondamento: arrotondamento / 100 } : {}),
    ...(bollo !== undefined ? { bollo: bollo / 100 } : {}),
  };
}
