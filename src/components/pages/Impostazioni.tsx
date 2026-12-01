import '../shared/Previdenza.css';
import { CassaHelp, CassaLink } from '../shared/CassaHelp';
import { InpsControls } from '../shared/InpsControls';
import { useEffect, useRef, useState } from 'react';
import { Download, Upload, Database, Plus, X, Edit, Trash2, Users, Palette, Building, FolderSync, RefreshCw, FolderOpen, AlertCircle, AlertTriangle, FileArchive, UserCircle, Coins, ChevronUp, ChevronDown, BookOpen } from '../shared/icons';
import { useApp } from '../../context/AppContext';
import type { CassaOrdinisticaId, Cliente, DeduzioneInpsModalita, EmittenteConfig, User, ValutaConfig } from '../../types';
import { denominazioneLegacy, paeseIvaProfilo, recapitiEmittente } from '../../lib/cedente';
import { getHashParam } from '../../hooks/useRoute';
import { getDeduzioneInpsModalita } from '../../lib/utils/deduzioneInps';
import { getCassaAmounts, calcolaCoefficienteMedioAteco, getAliquotaImpostaSostitutiva } from '../../lib/utils/forfettario';
import { CASSE_ORDINISTICHE, GESTIONI_PREVIDENZIALI } from '../../lib/constants/fiscali';
import { ThemeSwitch } from '../shared/ThemeSwitch';
import { ProposteInbox } from '../shared/ProposteInbox';
import { DesignStyleSwitch } from '../shared/DesignStyleSwitch';
import { getClientColor } from '../../lib/utils/colorUtils';
import { getStoricoTariffe, tariffaAllaData } from '../../lib/utils/tariffe';
import { formatDate } from '../../lib/utils/dateHelpers';
import {
  isFileSystemAccessSupported,
  getUnsupportedBrowserMessage,
  selectSyncFolder,
  clearStoredDirectoryHandle,
  getFolderName
} from '../../lib/utils/fileSystemSync';
import type { BackupKind } from '../../lib/sync/backup';
import type { BackupEntry, BackupPreview } from '../../lib/sync/restore';

const BACKUP_KIND_LABEL: Record<BackupKind, string> = {
  app: 'Automatico',
  mcp: 'Assistente',
  v1: 'Formato precedente',
  'pre-restore': 'Prima di un ripristino',
};

const formatSize = (bytes: number): string => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`);

const getClientDisplayColor = (cliente: Cliente): string => {
  return cliente.color || getClientColor(cliente.id);
};

interface ImpostazioniProps {
  setShowModal: (modal: string | null) => void;
  setEditingCliente: (cliente: Cliente) => void;
  handleExport: () => void;
}

export function Impostazioni({ setShowModal, setEditingCliente, handleExport }: ImpostazioniProps) {
  const {
    webMcpEnabled,
    webMcpStatus,
    webMcpError,
    setWebMcpEnabled,
    config,
    clienti,
    removeCliente,
    setConfig,
    showToast,
    syncFolderHandle,
    syncFolderName,
    isSyncing,
    lastSyncTime,
    syncNow,
    syncError,
    syncStatus,
    listBackups,
    previewBackup,
    restoreBackup,
    fatture,
    workLogs,
    scadenze,
    setSyncFolderHandle,
    setSyncFolderName,
    setLastSyncTime,
    users,
    currentUser,
    addUser,
    updateUser,
    deleteUser
  } = useApp();
  const [newAteco, setNewAteco] = useState<string>('');
  const [showUnsupportedMessage, setShowUnsupportedMessage] = useState(false);
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [newUserName, setNewUserName] = useState('');
  const [newValuta, setNewValuta] = useState<ValutaConfig>({ codice: '', simbolo: '' });
  const [showHistory, setShowHistory] = useState(false);
  const [backups, setBackups] = useState<BackupEntry[]>([]);
  const [loadingBackups, setLoadingBackups] = useState(false);
  const [pendingRestore, setPendingRestore] = useState<BackupPreview | null>(null);
  const [restoring, setRestoring] = useState(false);

  const loadBackups = async () => {
    setLoadingBackups(true);
    try {
      setBackups(await listBackups());
    } catch (err) {
      console.error('[Impostazioni] Lettura backup fallita:', err);
      showToast('Impossibile leggere i backup', 'error');
    } finally {
      setLoadingBackups(false);
    }
  };

  const toggleHistory = async () => {
    if (showHistory) {
      setShowHistory(false);
      setPendingRestore(null);
      return;
    }
    setShowHistory(true);
    await loadBackups();
  };

  const prepareRestore = async (name: string) => {
    try {
      setPendingRestore(await previewBackup(name));
    } catch (err) {
      console.error('[Impostazioni] Anteprima backup fallita:', err);
      showToast('Impossibile leggere il backup', 'error');
    }
  };

  const confirmRestore = async () => {
    if (!pendingRestore) return;
    setRestoring(true);
    try {
      await restoreBackup(pendingRestore.name);
      showToast('Ripristino completato');
      setPendingRestore(null);
      await loadBackups();
    } catch (err) {
      console.error('[Impostazioni] Ripristino fallito:', err);
      showToast(err instanceof Error ? err.message : 'Ripristino fallito', 'error');
    } finally {
      setRestoring(false);
    }
  };

  const handleSelectSyncFolder = async () => {
    if (!isFileSystemAccessSupported()) {
      setShowUnsupportedMessage(true);
      return;
    }

    try {
      const handle = await selectSyncFolder();
      if (handle) {
        setSyncFolderHandle(handle);
        setSyncFolderName(getFolderName(handle));
        showToast('Cartella di sincronizzazione selezionata!');
        // Primo giro subito, senza debounce
        void syncNow();
      }
    } catch (err) {
      showToast('Errore nella selezione della cartella', 'error');
    }
  };

  const handleRemoveSyncFolder = async () => {
    await clearStoredDirectoryHandle();
    setSyncFolderHandle(null);
    setSyncFolderName(null);
    setLastSyncTime(null);
    showToast('Cartella di sincronizzazione rimossa');
  };

  const annoCorrente = new Date().getFullYear();
  const [annoCassa, setAnnoCassa] = useState(annoCorrente);
  const anniAttivita = annoCorrente - config.annoApertura;

  const addAteco = () => {
    if (!newAteco || config.codiciAteco.includes(newAteco)) return;
    setConfig({ ...config, codiciAteco: [...config.codiciAteco, newAteco] });
    setNewAteco('');
  };

  const coefficienteMedio = calcolaCoefficienteMedioAteco(config.codiciAteco);
  const aliquotaCorrente = getAliquotaImpostaSostitutiva({
    annoApertura: config.annoApertura,
    annoImposta: annoCorrente,
    aliquotaOverride: config.aliquotaOverride,
  });

  const handleAddUser = async () => {
    if (!newUserName.trim()) return;
    try {
      await addUser(newUserName.trim());
      setNewUserName('');
      showToast('Utente creato!');
    } catch (error) {
      showToast('Errore nella creazione utente', 'error');
    }
  };

  const handleUpdateUser = async () => {
    if (!editingUser || !editingUser.nome.trim()) return;
    try {
      await updateUser(editingUser);
      setEditingUser(null);
      showToast('Utente aggiornato!');
    } catch (error) {
      showToast('Errore nell\'aggiornamento utente', 'error');
    }
  };

  const handleDeleteUser = async (userId: string) => {
    if (users.length <= 1) {
      showToast('Impossibile eliminare l\'ultimo utente', 'error');
      return;
    }
    if (!confirm('Sei sicuro di voler eliminare questo utente e tutti i suoi dati?')) return;
    try {
      await deleteUser(userId);
      showToast('Utente eliminato!');
    } catch (error) {
      showToast('Errore nell\'eliminazione utente', 'error');
    }
  };

  const recapiti = recapitiEmittente(config);
  const nomeLegacy = denominazioneLegacy(config);
  const titoloEmittente = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (getHashParam('sezione') === 'emittente') titoloEmittente.current?.focus();
  }, []);

  return (
    <>
      <div className="page-header">
        <h1 className="page-title">Impostazioni</h1>
        <p className="page-subtitle">Configura P.IVA e backup</p>
      </div>

      <div className="card">
        <h2 className="card-title"><BookOpen size={16} aria-hidden="true" style={{ display: 'inline', marginRight: 8, verticalAlign: 'middle' }} />Guida di Pivella</h2>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', flex: '1 1 260px' }}>
            Come funziona Pivella, pagina per pagina, e perché esiste.
          </p>
          <button className="btn btn-ghost" style={{ marginLeft: 'auto' }} onClick={() => { window.location.hash = '#/guida'; }}>
            <BookOpen size={18} aria-hidden="true" /> Apri la guida
          </button>
        </div>
      </div>

      <div className="card">
        <h2 className="card-title"><Database size={16} aria-hidden="true" style={{ display: 'inline', marginRight: 8, verticalAlign: 'middle' }} />Backup & Ripristino</h2>
        <div className="backup-section">
          <button className="btn btn-ghost" onClick={handleExport}><Download size={18} aria-hidden="true" /> Esporta backup</button>
          <button className="btn btn-primary" onClick={() => setShowModal('import')}><Upload size={18} aria-hidden="true" /> Importa backup</button>
        </div>
        <div className="backup-info">
          <h2>ℹ️ Info backup</h2>
          <p>I dati sono in IndexedDB (locale). Esporta regolarmente per sicurezza. Il JSON contiene: config, clienti, fatture e ore.</p>
        </div>
      </div>

      {/* Gestione Utenti */}
      <div className="card">
        <h2 className="card-title"><UserCircle size={16} aria-hidden="true" style={{ display: 'inline', marginRight: 8, verticalAlign: 'middle' }} />Gestione Utenti</h2>

        <div style={{ marginBottom: 16 }}>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', marginBottom: 12 }}>
            Utente corrente: <strong style={{ color: 'var(--accent-green)' }}>{currentUser?.nome}</strong>
          </p>
        </div>

        {/* Lista utenti */}
        <div className="table-wrapper" style={{ marginBottom: 16 }}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Nome</th>
                <th scope="col">Colore</th>
                <th scope="col">Creato il</th>
                <th scope="col"></th>
              </tr>
            </thead>
            <tbody>
              {users.map(user => (
                <tr key={user.id}>
                  <td style={{ fontWeight: user.id === currentUser?.id ? 600 : 400 }}>
                    {editingUser?.id === user.id ? (
                      <input
                        type="text"
                        className="input-field"
                        value={editingUser.nome}
                        onChange={(e) => setEditingUser({ ...editingUser, nome: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') handleUpdateUser();
                          if (e.key === 'Escape') setEditingUser(null);
                        }}
                        autoFocus
                        style={{ padding: '6px 10px', fontSize: '0.9rem' }}
                      />
                    ) : (
                      <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        {user.nome}
                        {user.id === currentUser?.id && (
                          <span className="badge badge-green">Attivo</span>
                        )}
                      </span>
                    )}
                  </td>
                  <td>
                    {editingUser?.id === user.id ? (
                      <input
                        type="color"
                        value={editingUser.color || '#19c2b4'}
                        onChange={(e) => setEditingUser({ ...editingUser, color: e.target.value })}
                        style={{ width: 40, height: 32, padding: 0, border: 'none', borderRadius: 6, cursor: 'pointer' }}
                      />
                    ) : (
                      <span
                        style={{
                          display: 'inline-block',
                          width: 24,
                          height: 24,
                          borderRadius: 6,
                          backgroundColor: user.color || '#19c2b4',
                          border: '2px solid var(--border)'
                        }}
                        title={user.color || '#19c2b4'}
                      />
                    )}
                  </td>
                  <td style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>
                    {new Date(user.createdAt).toLocaleDateString('it-IT')}
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 8 }}>
                      {editingUser?.id === user.id ? (
                        <>
                          <button
                            className="btn btn-primary btn-sm"
                            onClick={handleUpdateUser}
                          >
                            Salva
                          </button>
                          <button
                            className="btn btn-secondary btn-sm"
                            onClick={() => setEditingUser(null)}
                          >
                            Annulla
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            className="btn btn-secondary btn-sm"
                            onClick={() => setEditingUser({ ...user })}
                            aria-label={`Modifica ${user.nome}`}
                          >
                            <Edit size={16} aria-hidden="true" />
                          </button>
                          <button
                            className="btn btn-danger"
                            onClick={() => handleDeleteUser(user.id)}
                            aria-label={`Elimina ${user.nome}`}
                            disabled={users.length <= 1}
                            title={users.length <= 1 ? 'Impossibile eliminare l\'ultimo utente' : ''}
                          >
                            <Trash2 size={16} aria-hidden="true" />
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Aggiungi nuovo utente */}
        <div style={{ display: 'flex', gap: 8 }}>
          <input
            type="text"
            className="input-field"
            placeholder="Nome nuovo utente..."
            value={newUserName}
            onChange={(e) => setNewUserName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleAddUser()}
            style={{ flex: 1 }}
          />
          <button
            className="btn btn-primary"
            onClick={handleAddUser}
            disabled={!newUserName.trim()}
          >
            <Plus size={18} aria-hidden="true" /> Aggiungi
          </button>
        </div>

        <div className="backup-info" style={{ marginTop: 16 }}>
          <h2>Info multi-utenza</h2>
          <p>Ogni utente ha dati separati: clienti, fatture, ore lavorate e configurazione P.IVA. Cambia utente dal selettore in alto.</p>
        </div>
      </div>

      {/* Dati P.IVA */}
      <div className="card">
        <h2 className="card-title"><Building size={16} aria-hidden="true" style={{ display: 'inline', marginRight: 8, verticalAlign: 'middle' }} />Dati P.IVA</h2>

        <div className="grid-2">
          <div className="input-group">
            <label className="input-label" htmlFor="partita-iva">Partita IVA</label>
            <input type="text" id="partita-iva" className="input-field" value={config.partitaIva} onChange={(e) => setConfig({ ...config, partitaIva: e.target.value })} placeholder="12345678901" maxLength={paeseIvaProfilo(config) === 'IT' ? 11 : 28} style={{ fontFamily: 'Space Mono' }} />
          </div>
          <div className="input-group">
            <label className="input-label" htmlFor="iban">IBAN</label>
            <input
              type="text"
              id="iban"
              className="input-field"
              value={config.iban || ''}
              onChange={(e) => setConfig({ ...config, iban: e.target.value.replace(/\s/g, '').toUpperCase() })}
              placeholder="IT60X0542811101000000123456"
              style={{ fontFamily: 'Space Mono' }}
            />
          </div>
        </div>

        <div style={{ marginBottom: 8, fontSize: '0.85rem', color: 'var(--text-muted)' }}>
          Coordinate per conti esteri (es. UK). Nell'XML per lo SdI finiscono solo IBAN e BIC: intestatario, sort code e account number compaiono solo sulla fattura di cortesia.
        </div>
        <div className="grid-2">
          <div className="input-group">
            <label className="input-label" htmlFor="intestatario-conto">Intestatario conto</label>
            <input type="text" id="intestatario-conto" className="input-field" value={config.intestatarioConto || ''} onChange={(e) => setConfig({ ...config, intestatarioConto: e.target.value })} autoComplete="name" />
          </div>
          <div className="input-group">
            <label className="input-label" htmlFor="bic">BIC/SWIFT</label>
            <input type="text" id="bic" className="input-field" value={config.bic || ''} onChange={(e) => setConfig({ ...config, bic: e.target.value.replace(/\s/g, '').toUpperCase() })} placeholder="BARCGB22" style={{ fontFamily: 'Space Mono' }} />
          </div>
        </div>
        <div className="grid-2">
          <div className="input-group">
            <label className="input-label" htmlFor="sort-code">Sort code</label>
            <input type="text" id="sort-code" className="input-field" value={config.sortCode || ''} onChange={(e) => setConfig({ ...config, sortCode: e.target.value })} placeholder="20-00-00" inputMode="numeric" style={{ fontFamily: 'Space Mono' }} />
          </div>
          <div className="input-group">
            <label className="input-label" htmlFor="numero-conto">Account number</label>
            <input type="text" id="numero-conto" className="input-field" value={config.numeroConto || ''} onChange={(e) => setConfig({ ...config, numeroConto: e.target.value.replace(/\s/g, '') })} placeholder="55779911" inputMode="numeric" style={{ fontFamily: 'Space Mono' }} />
          </div>
        </div>

        <div className="grid-2">
          <div className="input-group">
            <label className="input-label" htmlFor="anno-apertura">Anno Apertura</label>
            <input type="number" id="anno-apertura" className="input-field" value={config.annoApertura} onChange={(e) => setConfig({ ...config, annoApertura: parseInt(e.target.value) })} min={2000} max={annoCorrente} />
            <div style={{ marginTop: 8, fontSize: '0.85rem', color: 'var(--text-muted)' }}>
              {config.aliquotaOverride !== null
                ? `✓ Override attivo: ${(aliquotaCorrente * 100).toFixed(2)}%`
                : anniAttivita < 5
                  ? `✓ Aliquota agevolata 5% (${5 - anniAttivita} anni rimasti)`
                  : 'Aliquota standard 15%'}
            </div>
          </div>
          <div className="input-group">
            <label className="input-label" htmlFor="aliquota-override">Override aliquota imposta sostitutiva</label>
            <input
              type="number"
              id="aliquota-override"
              className="input-field"
              value={config.aliquotaOverride !== null ? config.aliquotaOverride : ''}
              onChange={(e) => {
                const val = e.target.value;
                if (val === '') {
                  setConfig({ ...config, aliquotaOverride: null });
                } else {
                  const num = parseFloat(val);
                  if (!isNaN(num) && num >= 0 && num <= 100) {
                    setConfig({ ...config, aliquotaOverride: num });
                  }
                }
              }}
              placeholder="Automatico"
              min={0}
              max={100}
              step={0.01}
            />
          </div>
        </div>

        <div className="previdenza-form" style={{ marginTop: 16 }}>
        <div className={`previdenza-grid${config.gestionePrevidenziale === 'artigiani' || config.gestionePrevidenziale === 'commercianti' ? ' previdenza-grid-four' : ''}`}>
          <div className="previdenza-field">
            <label className="input-label" htmlFor="gestione-previdenziale">Previdenza</label>
            <select
              id="gestione-previdenziale"
              className="input-field"
              value={config.gestionePrevidenziale}
              onChange={(e) => setConfig({
                ...config,
                gestionePrevidenziale: e.target.value as typeof config.gestionePrevidenziale,
              })}
            >
              {GESTIONI_PREVIDENZIALI.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </div>

          {config.gestionePrevidenziale === 'cassa_ordinistica' ? (
            <div className="previdenza-field">
              <label className="input-label" htmlFor="cassa-ordinistica">Cassa professionale</label>
              <select id="cassa-ordinistica" className="input-field" value={config.cassaOrdinistica ?? ''}
                onChange={(e) => setConfig({ ...config, cassaOrdinistica: e.target.value as CassaOrdinisticaId })}>
                <option value="" disabled>Seleziona la tua cassa</option>
                {CASSE_ORDINISTICHE.map(cassa => <option key={cassa.value} value={cassa.value}>{cassa.label}</option>)}
              </select>
            </div>
          ) : (
            <InpsControls config={config} anno={annoCorrente} id="settings-inps" compact onChange={changes => setConfig({ ...config, ...changes })} />
          )}
        </div>

        {config.gestionePrevidenziale === 'cassa_ordinistica' && <p style={{ margin: '12px 0', fontSize: '0.85rem' }}><CassaLink cassa={config.cassaOrdinistica} /></p>}
        {config.gestionePrevidenziale === 'cassa_ordinistica' && config.cassaOrdinistica && (
          <div className="previdenza-grid previdenza-grid-three" style={{ marginTop: 16 }}>
            <div className="previdenza-field">
            <label className="input-label" htmlFor="anno-cassa">Anno dei contributi</label>
            <select id="anno-cassa" className="input-field" value={annoCassa} onChange={e => setAnnoCassa(Number(e.target.value))}>
              {Array.from({ length: 11 }, (_, i) => annoCorrente + 1 - i).map(anno => <option key={anno} value={anno}>{anno}</option>)}
            </select>
            </div>
              {([
                ['annui', 'Contributi annui da accantonare (€)'],
                ['deducibili', 'Contributi deducibili versati nell’anno (€)'],
              ] as const).map(([field, label]) => (
                <div className="previdenza-field" key={field}>
                  <label className="input-label" htmlFor={`cassa-${field}`}>{label}</label>
                  <input id={`cassa-${field}`} type="number" className="input-field" min={0} step={0.01}
                    placeholder="Inserisci importo"
                    value={getCassaAmounts(config, annoCassa)?.[field] ?? ''}
                    onChange={(e) => {
                      const value = e.target.value === '' ? null : Number(e.target.value);
                      if (value !== null && (!Number.isFinite(value) || value < 0)) return;
                      const key = config.cassaOrdinistica!;
                      setConfig({ ...config, contributiCassePerAnno: {
                        ...config.contributiCassePerAnno,
                        [key]: { ...config.contributiCassePerAnno?.[key],
                          [annoCassa]: { annui: null, deducibili: null, ...getCassaAmounts(config, annoCassa), [field]: value },
                        },
                      } });
                    }} />
                </div>
              ))}

          </div>
        )}

        {config.gestionePrevidenziale === 'cassa_ordinistica' && <CassaHelp cassa={config.cassaOrdinistica} anno={annoCassa} showLink={false} />}

        {config.gestionePrevidenziale !== 'cassa_ordinistica' && (
          <div className="previdenza-field" style={{ marginTop: 16 }}>
            <label className="input-label" htmlFor="deduzione-inps">Deduzione contributi INPS</label>
            <select
              id="deduzione-inps"
              className="input-field"
              aria-describedby="deduzione-inps-nota"
              value={getDeduzioneInpsModalita(config)}
              onChange={(e) => setConfig({ ...config, deduzioneInpsModalita: e.target.value as DeduzioneInpsModalita })}
            >
              <option value="cassa">Per cassa: versamenti dell’anno (predefinita)</option>
              <option value="competenza">Per competenza: solo stima previsionale</option>
            </select>
            <p id="deduzione-inps-nota" style={{ margin: '6px 0 0', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
              Nel forfettario i contributi si deducono nell’anno in cui li versi (art. 1, comma 64, L. 190/2014): contano le scadenze INPS dell’anno (pagate o in programma), stimate dalle fatture se non hai un piano, oppure il totale inserito a mano in Scadenze. La competenza usa i contributi dovuti stimati e serve solo come previsione, non per la dichiarazione.
            </p>
          </div>
        )}
        </div>

        <div style={{ marginTop: 16 }}>
          <label className="input-label">Codici ATECO</label>
          <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
            <input type="text" className="input-field" value={newAteco} onChange={(e) => setNewAteco(e.target.value)} placeholder="Es: 62.01.00" style={{ flex: 1 }} />
            <button className="btn btn-primary" onClick={addAteco} aria-label="Aggiungi codice ATECO"><Plus size={18} aria-hidden="true" /></button>
          </div>
          {config.codiciAteco.length > 0 ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              {config.codiciAteco.map((code, i) => (
                <div key={i} className="tag" style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  {code}
                  <button
                    type="button"
                    aria-label={`Rimuovi codice ${code}`}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 4, display: 'flex', alignItems: 'center', color: 'var(--text-secondary)', borderRadius: 4 }}
                    onClick={() => setConfig({ ...config, codiciAteco: config.codiciAteco.filter((_, j) => j !== i) })}
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                </div>
              ))}
              <span style={{ marginLeft: 'auto', fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                Coefficiente: <strong style={{ color: 'var(--accent-green)' }}>{coefficienteMedio}%</strong>
              </span>
            </div>
          ) : <p style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>Aggiungi ATECO per coefficiente redditività</p>}
        </div>
      </div>

      {/* Dati Emittente per fatture XML */}
      <div className="card">
        <h2 className="card-title" ref={titoloEmittente} tabIndex={-1}>Dati Emittente</h2>
        <div className="grid-2">
          <div className="input-group">
            <label className="input-label" htmlFor="emittente-denominazione">Denominazione (facoltativa)</label>
            <input type="text" id="emittente-denominazione" className="input-field" autoComplete="organization"
              maxLength={80} value={config.emittente?.denominazione ?? ''} aria-describedby="emittente-denominazione-hint"
              onChange={(e) => setConfig({ ...config, emittente: { ...config.emittente, denominazione: e.target.value } as EmittenteConfig })} />
            <small id="emittente-denominazione-hint">
              Se non inserisci la denominazione, l’XML usa nome e cognome.
              {nomeLegacy && <> Denominazione di cortesia precedente: <strong>{nomeLegacy}</strong>.</>}
            </small>
          </div>
          <div className="input-group">
            <label className="input-label" htmlFor="emittente-paese-iva">Paese della P. IVA</label>
            <input type="text" id="emittente-paese-iva" className="input-field" maxLength={2}
              value={paeseIvaProfilo(config)} onChange={(e) => setConfig({ ...config, partitaIvaPaese: e.target.value.toUpperCase() })} />
          </div>
        </div>

        <div className="grid-2">
          <div className="input-group">
            <label className="input-label" htmlFor="emittente-telefono">Telefono (facoltativo)</label>
            <input type="tel" id="emittente-telefono" className="input-field" autoComplete="tel" maxLength={12}
              value={recapiti.telefono ?? ''}
              onChange={(e) => setConfig({ ...config, emittente: { ...config.emittente, telefono: e.target.value } as EmittenteConfig })} />
          </div>
          <div className="input-group">
            <label className="input-label" htmlFor="emittente-email">Email (facoltativa)</label>
            <input type="email" id="emittente-email" className="input-field" autoComplete="email" maxLength={256}
              value={recapiti.email ?? ''}
              onChange={(e) => setConfig({ ...config, emittente: { ...config.emittente, email: e.target.value } as EmittenteConfig })} />
          </div>
        </div>

        <div className="input-group">
          <label className="input-label" htmlFor="emittente-cf">Codice Fiscale</label>
          <input
            type="text"
            id="emittente-cf"
            className="input-field"
            value={config.emittente?.codiceFiscale || ''}
            onChange={(e) => setConfig({
              ...config,
              emittente: { ...config.emittente, codiceFiscale: e.target.value.toUpperCase() } as EmittenteConfig
            })}
            placeholder="RSSMRA85M01H501Z"
            maxLength={16}
            style={{ fontFamily: 'Space Mono' }}
          />
        </div>

        <div className="grid-2">
          <div className="input-group">
            <label className="input-label" htmlFor="emittente-nome">Nome</label>
            <input
              type="text"
              id="emittente-nome"
              autoComplete="given-name"
              className="input-field"
              value={config.emittente?.nome || ''}
              onChange={(e) => setConfig({
                ...config,
                emittente: { ...config.emittente, nome: e.target.value.toUpperCase() } as EmittenteConfig
              })}
              placeholder="MARIO"
            />
          </div>
          <div className="input-group">
            <label className="input-label" htmlFor="emittente-cognome">Cognome</label>
            <input
              type="text"
              id="emittente-cognome"
              autoComplete="family-name"
              className="input-field"
              value={config.emittente?.cognome || ''}
              onChange={(e) => setConfig({
                ...config,
                emittente: { ...config.emittente, cognome: e.target.value.toUpperCase() } as EmittenteConfig
              })}
              placeholder="ROSSI"
            />
          </div>
        </div>

        <div className="grid-2">
          <div className="input-group">
            <label className="input-label" htmlFor="emittente-indirizzo">Indirizzo</label>
            <input
              type="text"
              id="emittente-indirizzo"
              autoComplete="address-line1"
              className="input-field"
              value={config.emittente?.indirizzo || ''}
              onChange={(e) => setConfig({
                ...config,
                emittente: { ...config.emittente, indirizzo: e.target.value.toUpperCase() } as EmittenteConfig
              })}
              placeholder="VIA ROMA"
            />
          </div>
          <div className="input-group">
            <label className="input-label" htmlFor="emittente-civico">N. Civico</label>
            <input
              type="text"
              id="emittente-civico"
              className="input-field"
              value={config.emittente?.numeroCivico || ''}
              onChange={(e) => setConfig({
                ...config,
                emittente: { ...config.emittente, numeroCivico: e.target.value } as EmittenteConfig
              })}
              placeholder="1"
            />
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(100px, 1fr))', gap: 12 }}>
          <div className="input-group">
            <label className="input-label" htmlFor="emittente-cap">CAP</label>
            <input
              type="text"
              id="emittente-cap"
              autoComplete="postal-code"
              className="input-field"
              value={config.emittente?.cap || ''}
              onChange={(e) => setConfig({
                ...config,
                emittente: { ...config.emittente, cap: e.target.value } as EmittenteConfig
              })}
              placeholder="00100"
              maxLength={5}
            />
          </div>
          <div className="input-group">
            <label className="input-label" htmlFor="emittente-comune">Comune</label>
            <input
              type="text"
              id="emittente-comune"
              autoComplete="address-level2"
              className="input-field"
              value={config.emittente?.comune || ''}
              onChange={(e) => setConfig({
                ...config,
                emittente: { ...config.emittente, comune: e.target.value.toUpperCase() } as EmittenteConfig
              })}
              placeholder="ROMA"
            />
          </div>
          <div className="input-group">
            <label className="input-label" htmlFor="emittente-provincia">Prov.</label>
            <input
              type="text"
              id="emittente-provincia"
              autoComplete="address-level1"
              className="input-field"
              value={config.emittente?.provincia || ''}
              onChange={(e) => setConfig({
                ...config,
                emittente: { ...config.emittente, provincia: e.target.value.toUpperCase() } as EmittenteConfig
              })}
              placeholder="RM"
              maxLength={2}
            />
          </div>
          <div className="input-group">
            <label className="input-label" htmlFor="emittente-nazione">Nazione della sede</label>
            <input type="text" id="emittente-nazione" className="input-field" autoComplete="country" maxLength={2}
              value={config.emittente?.nazione ?? 'IT'}
              onChange={(e) => setConfig({ ...config, emittente: { ...config.emittente, nazione: e.target.value.toUpperCase() } as EmittenteConfig })} />
          </div>
        </div>
      </div>

      {/* Valute */}
      <div className="card">
        <h2 className="card-title"><Coins size={16} aria-hidden="true" style={{ display: 'inline', marginRight: 8, verticalAlign: 'middle' }} />Valute</h2>

        {(config.valute || []).length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 16 }}>
            {(config.valute || []).map((v, i) => (
              <div key={`${v.codice}-${i}`} style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '6px 12px',
                background: i === 0 ? 'rgba(4, 120, 87, 0.1)' : 'var(--bg-secondary)',
                borderRadius: 8,
                border: i === 0 ? '1px solid var(--accent-green)' : '1px solid var(--border)',
              }}>
                <span style={{ fontWeight: 600, minWidth: 24, textAlign: 'center' }}>{v.simbolo}</span>
                <span style={{ flex: 1 }}>{v.codice}</span>
                {i === 0 && (
                  <span style={{ fontSize: '0.75rem', color: 'var(--accent-green)', fontWeight: 500 }}>default</span>
                )}
                <div style={{ display: 'flex', gap: 2 }}>
                  <button
                    type="button"
                    aria-label={`Sposta ${v.codice} su`}
                    disabled={i === 0}
                    style={{ background: 'none', border: 'none', cursor: i === 0 ? 'default' : 'pointer', padding: 2, display: 'flex', alignItems: 'center', color: i === 0 ? 'var(--text-muted)' : 'var(--text-secondary)', opacity: i === 0 ? 0.3 : 1 }}
                    onClick={() => {
                      const arr = [...(config.valute || [])];
                      [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]];
                      setConfig({ ...config, valute: arr });
                    }}
                  >
                    <ChevronUp size={16} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label={`Sposta ${v.codice} giù`}
                    disabled={i === (config.valute || []).length - 1}
                    style={{ background: 'none', border: 'none', cursor: i === (config.valute || []).length - 1 ? 'default' : 'pointer', padding: 2, display: 'flex', alignItems: 'center', color: i === (config.valute || []).length - 1 ? 'var(--text-muted)' : 'var(--text-secondary)', opacity: i === (config.valute || []).length - 1 ? 0.3 : 1 }}
                    onClick={() => {
                      const arr = [...(config.valute || [])];
                      [arr[i], arr[i + 1]] = [arr[i + 1], arr[i]];
                      setConfig({ ...config, valute: arr });
                    }}
                  >
                    <ChevronDown size={16} aria-hidden="true" />
                  </button>
                </div>
                <button
                  type="button"
                  aria-label={`Rimuovi valuta ${v.codice}`}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 4, display: 'flex', alignItems: 'center', color: 'var(--text-secondary)', borderRadius: 4 }}
                  onClick={() => setConfig({ ...config, valute: (config.valute || []).filter((_, j) => j !== i) })}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>
        )}

        <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
          <div className="input-group" style={{ flex: 1 }}>
            <label className="input-label" htmlFor="nuova-valuta-codice">Codice ISO 4217</label>
            <input
              type="text"
              id="nuova-valuta-codice"
              className="input-field"
              value={newValuta.codice}
              onChange={(e) => setNewValuta({ ...newValuta, codice: e.target.value.toUpperCase() })}
              placeholder="Es: GBP"
              maxLength={3}
            />
          </div>
          <div className="input-group" style={{ flex: 1 }}>
            <label className="input-label" htmlFor="nuova-valuta-simbolo">Simbolo</label>
            <input
              type="text"
              id="nuova-valuta-simbolo"
              className="input-field"
              value={newValuta.simbolo}
              onChange={(e) => setNewValuta({ ...newValuta, simbolo: e.target.value })}
              placeholder="Es: £"
              maxLength={3}
            />
          </div>
          <button
            className="btn btn-primary"
            style={{ marginBottom: 16 }}
            onClick={() => {
              if (!newValuta.codice || !newValuta.simbolo) return;
              if ((config.valute || []).some(v => v.codice === newValuta.codice)) return;
              setConfig({ ...config, valute: [...(config.valute || []), { ...newValuta }] });
              setNewValuta({ codice: '', simbolo: '' });
            }}
            disabled={!newValuta.codice || !newValuta.simbolo}
            aria-label="Aggiungi valuta"
          >
            <Plus size={18} aria-hidden="true" />
          </button>
        </div>
        <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: 4 }}>
          La prima valuta è quella predefinita. Per fatture in valuta estera, il cambio BCE verrà richiesto in fase di generazione XML.
        </p>
      </div>

      {/* Clienti */}
      <div className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 className="card-title" style={{ margin: 0 }}>Clienti ({clienti.length})</h2>
          <button className="btn btn-primary" onClick={() => setShowModal('add-cliente')}><Plus size={18} aria-hidden="true" /> Aggiungi</button>
        </div>
        {clienti.length > 0 ? (
          <div className="table-wrapper" style={{ marginTop: 16 }}>
          <table className="table">
            <thead><tr><th scope="col">Nome</th><th scope="col">P.IVA</th><th scope="col">Email</th><th scope="col">Tariffa</th><th scope="col"></th></tr></thead>
            <tbody>
              {clienti.map(c => (
                <tr key={c.id}>
                  <td style={{ fontWeight: 500 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ width: 10, height: 10, borderRadius: '50%', backgroundColor: getClientDisplayColor(c), flexShrink: 0, display: 'inline-block' }} />
                      {c.nome}
                    </span>
                  </td>
                  <td style={{ fontFamily: 'Space Mono' }}>{c.piva || '-'}</td>
                  <td>{c.email || '-'}</td>
                  <td>{(() => {
                    // Tariffa in vigore oggi; se lo storico parte nel futuro, la prima prevista.
                    const storico = getStoricoTariffe(c);
                    const t = tariffaAllaData(c, formatDate(new Date())) ?? storico[0];
                    if (!t) return '-';
                    const altre = storico.length - 1;
                    return `€${t.rate}/${t.billingUnit === 'ore' ? 'h' : 'gg'}${altre > 0 ? ` (+${altre} nello storico)` : ''}`;
                  })()}</td>
                  <td>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button className="btn btn-secondary btn-sm" onClick={() => { setEditingCliente({ ...c }); setShowModal('edit-cliente'); }} aria-label={`Modifica ${c.nome}`}><Edit size={16} aria-hidden="true" /></button>
                      <button className="btn btn-danger" onClick={() => removeCliente(c.id)} aria-label={`Elimina ${c.nome}`}><Trash2 size={16} aria-hidden="true" /></button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        ) : <div className="empty-state"><Users size={40} aria-hidden="true" /><p>Nessun cliente</p></div>}
      </div>

      {/* Aspetto */}
      <div className="card">
        <h2 className="card-title"><Palette size={16} aria-hidden="true" style={{ display: 'inline', marginRight: 8, verticalAlign: 'middle' }} />Aspetto</h2>

        <div style={{ marginBottom: 20 }}>
          <label className="input-label">Modalità colore</label>
          <ThemeSwitch />
        </div>

        <div>
          <label className="input-label">Tema</label>
          <DesignStyleSwitch />
        </div>
      </div>

      <div className="card">
        <h2 className="card-title">Assistente nel browser</h2>
        <p style={{ color: 'var(--text-secondary)', marginBottom: 12 }}>
          Un assistente compatibile con WebMCP può leggere clienti, fatture e riepilogo annuale del profilo selezionato e proporti una fattura.
          Le proposte richiedono la tua conferma qui sotto. Non serve una cartella di sincronizzazione.
        </p>
        <p style={{ color: 'var(--text-secondary)', marginBottom: 12 }}>
          L’assistente riceve i dati restituiti alle sue richieste. Le proposte WebMCP restano in questo browser; le fatture confermate seguono i normali backup e la sincronizzazione.
        </p>
        <button type="button" className="btn btn-secondary" aria-pressed={webMcpEnabled}
          disabled={webMcpStatus === 'unsupported'} onClick={() => setWebMcpEnabled(!webMcpEnabled)}>
          {webMcpEnabled ? 'Disattiva assistente nel browser' : 'Attiva assistente nel browser'}
        </button>
        <p role="status" style={{ marginTop: 8 }}>
          {webMcpStatus === 'unsupported' ? 'WebMCP non è disponibile in questo browser. Puoi continuare a usare il server MCP locale.'
            : webMcpStatus === 'active' ? 'Attivo per il profilo selezionato. Mantieni Pivella aperta mentre usi l’assistente.'
            : webMcpStatus === 'starting' ? 'Attivazione in corso…'
            : webMcpStatus === 'error' ? 'Impossibile attivare WebMCP. Disattiva e riattiva per riprovare.' : 'Disattivato.'}
        </p>
        {webMcpError && <p role="alert">{webMcpError}</p>}
      </div>
      <ProposteInbox />

      {/* Sincronizzazione Cartella */}
      <div className="card">
        <h2 className="card-title"><FolderSync size={16} aria-hidden="true" style={{ display: 'inline', marginRight: 8, verticalAlign: 'middle' }} />Sincronizzazione Cartella</h2>

        {showUnsupportedMessage && (
          <div className="backup-info" style={{ marginBottom: 16, borderColor: 'var(--accent-orange)' }}>
            <h2><AlertCircle size={16} style={{ display: 'inline', marginRight: 6, verticalAlign: 'middle' }} /> Browser non supportato</h2>
            <p>{getUnsupportedBrowserMessage()}</p>
            <button
              className="btn btn-secondary btn-sm"
              onClick={() => setShowUnsupportedMessage(false)}
              style={{ marginTop: 8 }}
            >
              Chiudi
            </button>
          </div>
        )}

        {syncError && (
          <div className="backup-info" role="alert" style={{ marginTop: 0, marginBottom: 16, border: '1px solid var(--accent-orange)' }}>
            <h2><AlertTriangle size={16} style={{ display: 'inline', marginRight: 6, verticalAlign: 'middle' }} /> Sincronizzazione sospesa</h2>
            <p>{syncError}</p>
            <p>I dati inseriti sono al sicuro in questo browser. Il file nella cartella resta indietro finché il problema non è risolto.</p>
            <button className="btn btn-secondary btn-sm" onClick={() => void syncNow()} disabled={isSyncing} style={{ marginTop: 8 }}>
              <RefreshCw size={16} className={isSyncing ? 'spinning' : ''} aria-hidden="true" /> Riprova
            </button>
          </div>
        )}

        {syncFolderHandle && syncFolderName ? (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
              <FolderOpen size={20} style={{ color: 'var(--accent-green)' }} />
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 500 }}>{syncFolderName}</div>
                {lastSyncTime && (
                  <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                    Ultimo sync: {lastSyncTime.toLocaleTimeString()}
                  </div>
                )}
                {syncStatus && (
                  <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                    Conflitti risolti: {syncStatus.conflicts}. Record archiviati: {syncStatus.archived}.
                  </div>
                )}
              </div>
            </div>
            <div className="backup-section">
              <button
                className="btn btn-primary"
                onClick={() => void syncNow()}
                disabled={isSyncing}
              >
                <RefreshCw size={18} className={isSyncing ? 'spinning' : ''} aria-hidden="true" />
                {isSyncing ? 'Sincronizzazione...' : 'Sincronizza Ora'}
              </button>
              <button
                className="btn btn-secondary"
                onClick={handleSelectSyncFolder}
                disabled={isSyncing}
              >
                <FolderOpen size={18} aria-hidden="true" /> Cambia Cartella
              </button>
              <button
                className="btn btn-danger"
                onClick={handleRemoveSyncFolder}
                disabled={isSyncing}
              >
                <X size={18} aria-hidden="true" /> Rimuovi
              </button>
              <button
                className="btn btn-ghost"
                onClick={() => void toggleHistory()}
              >
                <FileArchive size={18} aria-hidden="true" /> {showHistory ? 'Nascondi cronologia' : 'Cronologia sincronizzazione'}
              </button>
            </div>

            {showHistory && (
              <div style={{ marginTop: 16 }}>
                {loadingBackups ? (
                  <p style={{ color: 'var(--text-muted)' }}>Lettura dei backup...</p>
                ) : backups.length === 0 ? (
                  <p style={{ color: 'var(--text-muted)' }}>Nessun backup nella cartella. Il primo viene creato alla prima modifica dopo il collegamento.</p>
                ) : (
                  <div className="table-wrapper">
                    <table className="table">
                      <thead>
                        <tr><th scope="col">Data</th><th scope="col">Tipo</th><th scope="col">Dimensione</th><th scope="col">Azioni</th></tr>
                      </thead>
                      <tbody>
                        {backups.map((b) => (
                          <tr key={b.name}>
                            <td>{b.timestamp.toLocaleString()}</td>
                            <td>{BACKUP_KIND_LABEL[b.kind]}</td>
                            <td>{formatSize(b.size)}</td>
                            <td>
                              <button className="btn btn-secondary btn-sm" onClick={() => void prepareRestore(b.name)} disabled={isSyncing || restoring}>
                                Ripristina
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {pendingRestore && (
                  <div className="backup-info" role="dialog" aria-label="Conferma ripristino" style={{ border: '1px solid var(--accent-orange)' }}>
                    <h2><AlertTriangle size={16} style={{ display: 'inline', marginRight: 6, verticalAlign: 'middle' }} /> Confermi il ripristino?</h2>
                    <p>
                      Il backup del {backups.find((b) => b.name === pendingRestore.name)?.timestamp.toLocaleString()} contiene {pendingRestore.counts.clienti} clienti, {pendingRestore.counts.fatture} fatture, {pendingRestore.counts.workLogs} giornate e {pendingRestore.counts.scadenze} scadenze, per {pendingRestore.users.length === 0 ? 'nessun profilo' : pendingRestore.users.map((u) => u.nome).join(', ')}.
                    </p>
                    <p>
                      Oggi il profilo corrente ha {clienti.length} clienti, {fatture.length} fatture, {workLogs.length} giornate e {scadenze.length} scadenze. Il ripristino sostituisce tutto, per tutti i profili. Lo stato attuale viene prima salvato come backup, così puoi tornare indietro.
                    </p>
                    <div className="backup-section" style={{ marginTop: 8 }}>
                      <button className="btn btn-danger" onClick={() => void confirmRestore()} disabled={restoring}>
                        {restoring ? 'Ripristino...' : 'Sì, ripristina'}
                      </button>
                      <button className="btn btn-secondary" onClick={() => setPendingRestore(null)} disabled={restoring}>Annulla</button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </>
        ) : (
          <>
            <p style={{ color: 'var(--text-secondary)', marginBottom: 16 }}>
              Seleziona una cartella su questo computer per tenere i dati in un file, con backup automatici a ogni modifica.
            </p>
            <button className="btn btn-primary" onClick={handleSelectSyncFolder}>
              <FolderOpen size={18} aria-hidden="true" /> Seleziona Cartella
            </button>
          </>
        )}

        <div className="backup-info" style={{ marginTop: 16 }}>
          <h2>ℹ️ Come funziona</h2>
          <p>I dati vengono salvati nel file <code>pivella-sync.json</code> dentro la cartella scelta. Prima di ogni scrittura il file precedente viene copiato in <code>pivella-backups</code>: si conservano gli ultimi 30 backup, poi uno al giorno per 90 giorni. Il file originale del formato precedente, se c'era, viene conservato per sempre.</p>
          <p style={{ marginTop: 8 }}>Cartelle sincronizzate da servizi cloud (Dropbox, iCloud Drive, Google Drive, OneDrive): supporto in beta. Con poche scritture funziona, ma se due dispositivi scrivono nello stesso momento il servizio può creare una "copia in conflitto" che la sincronizzazione ignora. Se la vedi, controlla i backup.</p>
          <p style={{ marginTop: 8 }}>Copiare a mano un backup sopra <code>pivella-sync.json</code> non è un ripristino: usa la cronologia qui sopra, altrimenti le modifiche più recenti vincerebbero comunque.</p>
        </div>
      </div>
    </>
  );
}
