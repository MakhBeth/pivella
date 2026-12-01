import test from 'node:test';
import assert from 'node:assert/strict';
import { pubblicaPerProfiloAttivo } from './useProfiloAttivo';

test('manual backup restored late does not publish config, lists, toast or modal completion to the next profile', async () => {
  for (const cambioProfilo of [true, false]) {
    const profiloContesto = new AbortController();
    const profiloPagina = new AbortController();
    let ricaricata!: (valore: { config: string; liste: string[] }) => void;
    const attesaDb = new Promise<{ config: string; liste: string[] }>(resolve => { ricaricata = resolve; });
    const stato = { config: 'originale A', liste: ['A'], toast: '', modale: 'import' };
    const ripristino = pubblicaPerProfiloAttivo(profiloContesto.signal, attesaDb, dati => {
      Object.assign(stato, dati, { toast: 'Dati importati!' });
    });
    const pagina = pubblicaPerProfiloAttivo(profiloPagina.signal, ripristino, () => { stato.modale = ''; });
    if (cambioProfilo) {
      profiloContesto.abort();
      profiloPagina.abort();
      Object.assign(stato, { config: 'config B', liste: ['B'], modale: 'modale B' });
    }
    ricaricata({ config: 'backup A', liste: ['backup A'] });
    await pagina;
    assert.deepEqual(stato, cambioProfilo
      ? { config: 'config B', liste: ['B'], toast: '', modale: 'modale B' }
      : { config: 'backup A', liste: ['backup A'], toast: 'Dati importati!', modale: '' });
  }
});
