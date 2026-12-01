import { useState, lazy, Suspense, useRef, useEffect, useLayoutEffect, useCallback } from "react";
import {
  Settings,
  FileText,
  LayoutDashboard,
  Calendar,
  Download,
  Upload,
  Github,
  FilePlus,
  CalendarClock,
  Calculator,
  MoreHorizontal,
} from './shared/icons';
import { AppProvider, useApp } from "../context/AppContext";
import { Toast } from "./shared/Toast";
import { ProposteBanner } from "./shared/ProposteInbox";
import { requestCortesiaFor } from "./pages/FatturaCortesia";
import { LoadingSpinner } from "./shared/LoadingSpinner";
import { useDesignStyle } from "./shared/DesignStyleSwitch";
import { UserSelector } from "./shared/UserSelector";
import { parseFatturaXML, extractXmlFromZip } from "../lib/utils/xmlParsing";
import { processBatchXmlFiles, salvaImportXml } from "../lib/utils/batchImport";
import { conStoricoTariffe, getStoricoTariffe } from "../lib/utils/tariffe";
import { validaDeduzioneInpsConfig } from "../lib/utils/deduzioneInps";
import { autoPopulateConfig } from "../lib/utils/configAutoPopulate";
import { validaCampiCedenteBackup } from "../lib/cedentePersistenza";
import type { Cliente, Fattura, ImportSummary, WorkLog } from "../types";
import { MISC_CLIENT_ID } from "../types";
import { pubblicaPerProfiloAttivo, useProfiloAttivo } from "../hooks/useProfiloAttivo";
import { useRoute, type Route } from "../hooks/useRoute";
import "@fontsource/dm-sans/400.css";
import "@fontsource/dm-sans/500.css";
import "@fontsource/dm-sans/600.css";
import "@fontsource/dm-sans/700.css";
import "@fontsource/space-mono/400.css";
import "@fontsource/space-mono/700.css";
import "../styles/theme.css";

// Lazy load pages
const Dashboard = lazy(() =>
  import("./pages/Dashboard").then((m) => ({ default: m.Dashboard })),
);
const FatturePage = lazy(() =>
  import("./pages/Fatture").then((m) => ({ default: m.FatturePage })),
);
const Calendario = lazy(() =>
  import("./pages/Calendario").then((m) => ({ default: m.Calendario })),
);
const Impostazioni = lazy(() =>
  import("./pages/Impostazioni").then((m) => ({ default: m.Impostazioni })),
);
const FatturaCortesia = lazy(() =>
  import("./pages/FatturaCortesia").then((m) => ({
    default: m.FatturaCortesia,
  })),
);
const Scadenze = lazy(() =>
  import("./pages/Scadenze").then((m) => ({ default: m.Scadenze })),
);
const Simulatore = lazy(() =>
  import("./pages/Simulatore").then((m) => ({ default: m.Simulatore })),
);
const Guida = lazy(() =>
  import("./pages/Guida").then((m) => ({ default: m.Guida })),
);

// Lazy load modals
const UploadFatturaModal = lazy(() =>
  import("./modals/UploadFatturaModal").then((m) => ({
    default: m.UploadFatturaModal,
  })),
);
const BatchUploadModal = lazy(() =>
  import("./modals/BatchUploadModal").then((m) => ({
    default: m.BatchUploadModal,
  })),
);
const UploadZipModal = lazy(() =>
  import("./modals/UploadZipModal").then((m) => ({
    default: m.UploadZipModal,
  })),
);
const ImportSummaryModal = lazy(() =>
  import("./modals/ImportSummaryModal").then((m) => ({
    default: m.ImportSummaryModal,
  })),
);
const AddClienteModal = lazy(() =>
  import("./modals/AddClienteModal").then((m) => ({
    default: m.AddClienteModal,
  })),
);
const EditClienteModal = lazy(() =>
  import("./modals/EditClienteModal").then((m) => ({
    default: m.EditClienteModal,
  })),
);
const AddWorkLogModal = lazy(() =>
  import("./modals/AddWorkLogModal").then((m) => ({
    default: m.AddWorkLogModal,
  })),
);
const EditWorkLogModal = lazy(() =>
  import("./modals/EditWorkLogModal").then((m) => ({
    default: m.EditWorkLogModal,
  })),
);
const ImportBackupModal = lazy(() =>
  import("./modals/ImportBackupModal").then((m) => ({
    default: m.ImportBackupModal,
  })),
);
const EditDataIncassoModal = lazy(() =>
  import("./modals/EditDataIncassoModal").then((m) => ({
    default: m.EditDataIncassoModal,
  })),
);
const ManageServicesModal = lazy(() =>
  import("./modals/ManageServicesModal").then((m) => ({
    default: m.ManageServicesModal,
  })),
);
const NuovaFatturaModal = lazy(() =>
  import("./modals/NuovaFatturaModal").then((m) => ({
    default: m.NuovaFatturaModal,
  })),
);
const ScadenzaDetailModal = lazy(() =>
  import("./modals/ScadenzaDetailModal").then((m) => ({
    default: m.ScadenzaDetailModal,
  })),
);
const CalendarDayModal = lazy(() =>
  import("./modals/CalendarDayModal").then((m) => ({
    default: m.CalendarDayModal,
  })),
);

function ForfettarioAppInner() {
  const {
    toast,
    exportData,
    importData,
    clienti,
    fatture,
    showToast,
    addCliente,
    addFattura,
    addWorkLog,
    updateCliente,
    updateFattura,
    updateWorkLog,
    config,
    setConfig,
    currentUserId,
  } = useApp();

  // Initialize design style on app load
  useDesignStyle();

  // MISC virtual client for non-billable work (conferences, maintenance, etc.)
  const miscClient: Cliente = { id: MISC_CLIENT_ID, userId: '', nome: '🔧 Misc', billingUnit: 'ore', rate: 0, color: '#8b5cf6' };
  const clientiWithMisc = [...clienti, miscClient];

  const { currentRoute: currentPage, navigate: setCurrentPage } = useRoute();

  // First launch: show the guide once, unless the user already dismissed it
  // or landed on a specific route via deep link
  useEffect(() => {
    const dismissed = localStorage.getItem("pivella-guide-dismissed") === "true";
    const landedOnDefault = window.location.hash.replace(/^#\/?/, "") === "";
    if (!dismissed && landedOnDefault) {
      setCurrentPage("guida");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [showModal, setShowModal] = useState<string | null>(null);
  const profiloAttivo = useProfiloAttivo(currentUserId);
  const profiloCaricato = currentUserId !== null && config.userId === currentUserId;
  useLayoutEffect(() => {
    setShowModal(modal => modal === 'upload-fattura' || modal === 'batch-upload-fattura' || modal === 'upload-zip' || modal === 'import-summary' || modal === 'import' ? null : modal);
  }, [currentUserId]);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [annoSelezionato, setAnnoSelezionato] = useState<number>(
    new Date().getFullYear(),
  );

  const [newCliente, setNewCliente] = useState<Partial<Cliente>>({
    nome: "",
    piva: "",
    email: "",
  });
  const [editingCliente, setEditingCliente] = useState<Cliente | null>(null);
  const [editingFattura, setEditingFattura] = useState<Fattura | null>(null);
  const [importSummary, setImportSummary] = useState<ImportSummary | null>(
    null,
  );
  const [newWorkLog, setNewWorkLog] = useState<Partial<WorkLog>>({
    clienteId: "",
    quantita: undefined,
    tipo: "ore",
    note: "",
  });
  const [editingWorkLog, setEditingWorkLog] = useState<WorkLog | null>(null);
  const [selectedScadenzeDate, setSelectedScadenzeDate] = useState<
    string | null
  >(null);

  // Mobile "Altro" menu state
  const [isAltroMenuOpen, setIsAltroMenuOpen] = useState(false);
  const altroMenuRef = useRef<HTMLDivElement>(null);
  const altroButtonRef = useRef<HTMLButtonElement>(null);
  const altroMenuItemsRef = useRef<(HTMLButtonElement | null)[]>([]);

  // Close menu when clicking outside
  useEffect(() => {
    if (!isAltroMenuOpen) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (
        altroMenuRef.current &&
        !altroMenuRef.current.contains(event.target as Node)
      ) {
        setIsAltroMenuOpen(false);
        altroButtonRef.current?.focus();
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [isAltroMenuOpen]);

  // Focus trap and keyboard navigation for Altro menu
  const handleAltroKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (!isAltroMenuOpen) return;

      const items = altroMenuItemsRef.current.filter(Boolean) as HTMLButtonElement[];
      const currentIndex = items.findIndex(
        (item) => item === document.activeElement
      );

      switch (event.key) {
        case "Escape":
          event.preventDefault();
          setIsAltroMenuOpen(false);
          altroButtonRef.current?.focus();
          break;
        case "ArrowUp":
          event.preventDefault();
          if (currentIndex > 0) {
            items[currentIndex - 1].focus();
          } else {
            items[items.length - 1].focus();
          }
          break;
        case "ArrowDown":
          event.preventDefault();
          if (currentIndex < items.length - 1) {
            items[currentIndex + 1].focus();
          } else {
            items[0].focus();
          }
          break;
        case "Tab":
          // Focus trap
          if (event.shiftKey && currentIndex === 0) {
            event.preventDefault();
            items[items.length - 1].focus();
          } else if (!event.shiftKey && currentIndex === items.length - 1) {
            event.preventDefault();
            items[0].focus();
          }
          break;
        case "Home":
          event.preventDefault();
          items[0]?.focus();
          break;
        case "End":
          event.preventDefault();
          items[items.length - 1]?.focus();
          break;
      }
    },
    [isAltroMenuOpen]
  );

  // Focus first item when menu opens
  useEffect(() => {
    if (isAltroMenuOpen) {
      // Small delay to ensure DOM is ready
      requestAnimationFrame(() => {
        altroMenuItemsRef.current[0]?.focus();
      });
    }
  }, [isAltroMenuOpen]);

  const handleAltroItemClick = (page: Route) => {
    setCurrentPage(page);
    setIsAltroMenuOpen(false);
  };

  // Check if current page is in the "Altro" menu
  const isAltroPageActive = ["fattura-cortesia", "scadenze", "simulatore"].includes(currentPage);

  type FileXml = { name: string; content: string };
  const importaXml = async (leggi: () => Promise<FileXml[]>, tipo: 'singolo' | 'batch' | 'zip') => {
    const profilo = profiloAttivo.current;
    if (!profiloCaricato || !profilo || profilo.userId !== currentUserId) return;
    const { signal } = profilo;
    try {
      const xmlFiles = await leggi();
      if (!xmlFiles.length) {
        if (!signal.aborted && tipo === 'zip') showToast('Nessun file XML trovato nel ZIP', 'error');
        return;
      }
      const result = await processBatchXmlFiles(xmlFiles, fatture, clienti, parseFatturaXML, null, undefined, config.valute);
      const { summary } = result;
      if (tipo === 'singolo' && summary.failed > 0) {
        if (!signal.aborted) showToast(summary.failedFiles[0]?.error || 'Errore parsing XML', 'error');
        return;
      }
      // Questi callback sono quelli del render di partenza e salvano sotto il suo userId.
      await salvaImportXml(result, { addCliente, addFattura, updateFattura }, signal, () => {
        if (result.cedentiValidi.length) {
          setConfig(current => {
            if (signal.aborted || current.userId !== profilo.userId) return current;
            const update = autoPopulateConfig(result.cedentiValidi, current);
            return update ? { ...current, ...update } : current;
          });
        }
        if (tipo !== 'singolo') {
          setShowModal('import-summary');
          setImportSummary(summary);
          return;
        }
        setShowModal(null);
        const avvisoRighe = summary.righeNonImportate[0] ? ` Righe non importate: ${summary.righeNonImportate[0].motivo}.` : '';
        if (summary.enriched > 0) showToast('Fattura già presente: righe aggiunte.');
        else if (summary.duplicates > 0) showToast(`Fattura già presente.${avvisoRighe}`);
        else showToast(`Fattura caricata!${avvisoRighe}`);
      });
    } catch (error: unknown) {
      console.error('Errore caricamento fatture:', error);
      if (signal.aborted) return;
      const messaggio = error instanceof Error ? error.message : 'errore sconosciuto';
      const etichetta = tipo === 'zip' ? 'Errore caricamento ZIP' : tipo === 'batch' ? 'Errore import batch' : 'Errore caricamento fattura';
      showToast(`${etichetta}: ${messaggio}`, 'error');
    }
  };

  const handleFatturaUpload = (file: File) => importaXml(async () => [{ name: file.name, content: await file.text() }], 'singolo');
  const handleBatchUpload = (files: FileList) => importaXml(async () => {
    const xmlFiles: FileXml[] = [];
    for (const file of Array.from(files)) xmlFiles.push({ name: file.name, content: await file.text() });
    return xmlFiles;
  }, 'batch');
  const handleZipUpload = (file: File) => importaXml(() => extractXmlFromZip(file), 'zip');

  const handleImport = async (file: File) => {
    const profilo = profiloAttivo.current;
    if (!profiloCaricato || !profilo || profilo.userId !== currentUserId) return;
    const { signal } = profilo;
    try {
      const text = await file.text();
      if (signal.aborted) return;
      const data = JSON.parse(text);
      const erroreConfig = Array.isArray(data?.config)
        ? data.config.map((c: unknown) => typeof c === 'object' && c !== null ? validaDeduzioneInpsConfig(c as Record<string, unknown>) : 'config non valida').find(Boolean)
        : null;
      const erroreBackup = erroreConfig || validaCampiCedenteBackup(data);
      if (erroreBackup) {
        showToast(`Backup non valido: ${erroreBackup}`, "error");
        return;
      }
      await pubblicaPerProfiloAttivo(signal, importData(data), () => setShowModal(null));
    } catch {
      if (!signal.aborted) showToast("Errore import", "error");
    }
  };

  return (
    <>
      <a href="#main-content" className="skip-link">
        Salta al contenuto principale
      </a>
      <div className="app-container">
        <nav className="sidebar">
          <div className="sidebar-header">
            <div>
              <div className="logo">Piv<span className="logo-light">ell</span>a</div>
              <div className="logo-sub">Gestione P.IVA in forfettario</div>
            </div>
            <div className="mobile-header-user">
              <UserSelector compact />
            </div>
          </div>

          <UserSelector />

          <nav className="nav-items" aria-label="Navigazione principale">
            <button
              type="button"
              className={`nav-item ${currentPage === "dashboard" ? "active" : ""}`}
              onClick={() => setCurrentPage("dashboard")}
              aria-current={currentPage === "dashboard" ? "page" : undefined}
            >
              <LayoutDashboard size={20} aria-hidden="true" /> Dashboard
            </button>
            <button
              type="button"
              className={`nav-item ${currentPage === "fatture" ? "active" : ""}`}
              onClick={() => setCurrentPage("fatture")}
              aria-current={currentPage === "fatture" ? "page" : undefined}
            >
              <FileText size={20} aria-hidden="true" /> Fatture
            </button>
            <button
              type="button"
              className={`nav-item ${currentPage === "calendario" ? "active" : ""}`}
              onClick={() => setCurrentPage("calendario")}
              aria-current={currentPage === "calendario" ? "page" : undefined}
            >
              <Calendar size={20} aria-hidden="true" /> Calendario
            </button>
            {/* Desktop only: show all items */}
            <button
              type="button"
              className={`nav-item nav-item-desktop ${currentPage === "fattura-cortesia" ? "active" : ""}`}
              onClick={() => setCurrentPage("fattura-cortesia")}
              aria-current={
                currentPage === "fattura-cortesia" ? "page" : undefined
              }
            >
              <FilePlus size={20} aria-hidden="true" /> Fattura di Cortesia
            </button>
            <button
              type="button"
              className={`nav-item nav-item-desktop ${currentPage === "scadenze" ? "active" : ""}`}
              onClick={() => setCurrentPage("scadenze")}
              aria-current={currentPage === "scadenze" ? "page" : undefined}
            >
              <CalendarClock size={20} aria-hidden="true" /> Scadenze
            </button>
            <button
              type="button"
              className={`nav-item nav-item-desktop ${currentPage === "simulatore" ? "active" : ""}`}
              onClick={() => setCurrentPage("simulatore")}
              aria-current={currentPage === "simulatore" ? "page" : undefined}
            >
              <Calculator size={20} aria-hidden="true" /> Simulatore
            </button>
            {/* Mobile only: Altro dropup menu */}
            <div
              className="nav-item-altro-wrapper"
              ref={altroMenuRef}
              onKeyDown={handleAltroKeyDown}
            >
              <button
                ref={altroButtonRef}
                type="button"
                className={`nav-item nav-item-mobile ${isAltroPageActive ? "active" : ""}`}
                onClick={() => setIsAltroMenuOpen(!isAltroMenuOpen)}
                aria-expanded={isAltroMenuOpen}
                aria-controls="altro-menu"
                aria-haspopup="menu"
              >
                <MoreHorizontal size={20} aria-hidden="true" /> Altro
              </button>
              <div
                id="altro-menu"
                className={`altro-dropup-menu ${isAltroMenuOpen ? "open" : ""}`}
                role="menu"
                aria-label="Menu Altro"
                aria-hidden={!isAltroMenuOpen}
              >
                <button
                  ref={(el) => { altroMenuItemsRef.current[0] = el; }}
                  type="button"
                  className={`altro-menu-item ${currentPage === "fattura-cortesia" ? "active" : ""}`}
                  onClick={() => handleAltroItemClick("fattura-cortesia")}
                  role="menuitem"
                  tabIndex={isAltroMenuOpen ? 0 : -1}
                  aria-current={currentPage === "fattura-cortesia" ? "page" : undefined}
                >
                  <FilePlus size={18} aria-hidden="true" /> Fattura di Cortesia
                </button>
                <button
                  ref={(el) => { altroMenuItemsRef.current[1] = el; }}
                  type="button"
                  className={`altro-menu-item ${currentPage === "scadenze" ? "active" : ""}`}
                  onClick={() => handleAltroItemClick("scadenze")}
                  role="menuitem"
                  tabIndex={isAltroMenuOpen ? 0 : -1}
                  aria-current={currentPage === "scadenze" ? "page" : undefined}
                >
                  <CalendarClock size={18} aria-hidden="true" /> Scadenze
                </button>
                <button
                  ref={(el) => { altroMenuItemsRef.current[2] = el; }}
                  type="button"
                  className={`altro-menu-item ${currentPage === "simulatore" ? "active" : ""}`}
                  onClick={() => handleAltroItemClick("simulatore")}
                  role="menuitem"
                  tabIndex={isAltroMenuOpen ? 0 : -1}
                  aria-current={currentPage === "simulatore" ? "page" : undefined}
                >
                  <Calculator size={18} aria-hidden="true" /> Simulatore
                </button>
              </div>
            </div>
            <button
              type="button"
              className={`nav-item ${currentPage === "impostazioni" ? "active" : ""}`}
              onClick={() => setCurrentPage("impostazioni")}
              aria-current={currentPage === "impostazioni" ? "page" : undefined}
            >
              <Settings size={20} aria-hidden="true" /> Impostazioni
            </button>
          </nav>

          <div style={{ display: "flex", gap: 8 }}>
            <button
              className="btn btn-secondary btn-sm"
              style={{ flex: 1 }}
              onClick={exportData}
            >
              <Download size={16} aria-hidden="true" /> Export
            </button>
            <button
              className="btn btn-secondary btn-sm"
              style={{ flex: 1 }}
              onClick={() => setShowModal("import")}
            >
              <Upload size={16} aria-hidden="true" /> Import
            </button>
          </div>

          <div className="footer">
            <div className="footer-credits">
              Made by{" "}
              <a
                href="https://github.com/MakhBeth"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="MakhBeth (si apre in una nuova finestra)"
              >
                MakhBeth
              </a>
            </div>
            <div className="footer-privacy">🔒 All data stays local</div>
            <div className="footer-disclaimer">💵 I conti sono solo stime</div>
            <div className="footer-link">
              <a
                href="https://github.com/MakhBeth/pivella"
                target="_blank"
                rel="noopener noreferrer"
                lang="en"
                aria-label="View on GitHub (opens in a new window)"
              >
                <Github size={16} aria-hidden="true" /> View on GitHub
              </a>
            </div>
          </div>
        </nav>

        <main id="main-content" className="main-content">
          <ProposteBanner showLink={currentPage !== "impostazioni"} />
          {profiloCaricato || currentPage === "guida" ? <Suspense fallback={<LoadingSpinner />}>
            {currentPage === "dashboard" && (
              <Dashboard
                annoSelezionato={annoSelezionato}
                setAnnoSelezionato={setAnnoSelezionato}
              />
            )}

            {currentPage === "fatture" && (
              <FatturePage
                setShowModal={setShowModal}
                setEditingFattura={setEditingFattura}
                onOpenCortesia={(id) => {
                  if (!profiloCaricato || !currentUserId) return;
                  requestCortesiaFor(currentUserId, id);
                  setCurrentPage("fattura-cortesia");
                }}
              />
            )}

            {currentPage === "calendario" && (
              <Calendario
                setShowModal={setShowModal}
                setSelectedDate={setSelectedDate}
                setEditingWorkLog={setEditingWorkLog}
                setSelectedScadenzeDate={setSelectedScadenzeDate}
              />
            )}

            {currentPage === "fattura-cortesia" && <FatturaCortesia key={currentUserId} />}

            {currentPage === "scadenze" && <Scadenze />}

            {currentPage === "simulatore" && <Simulatore />}

            {currentPage === "guida" && (
              <Guida onDismiss={() => setCurrentPage("dashboard")} />
            )}

            {currentPage === "impostazioni" && (
              <Impostazioni
                setShowModal={setShowModal}
                setEditingCliente={setEditingCliente}
                handleExport={exportData}
              />
            )}
          </Suspense> : <LoadingSpinner />}
        </main>

        {/* MODALS - Lazy loaded, rendered only when open */}
        {profiloCaricato && <Suspense fallback={null}>
          {profiloCaricato && showModal === "upload-fattura" && (
            <UploadFatturaModal
              isOpen={true}
              onClose={() => setShowModal(null)}
              onUpload={handleFatturaUpload}
            />
          )}

          {profiloCaricato && showModal === "batch-upload-fattura" && (
            <BatchUploadModal
              isOpen={true}
              onClose={() => setShowModal(null)}
              onUpload={handleBatchUpload}
            />
          )}

          {profiloCaricato && showModal === "upload-zip" && (
            <UploadZipModal
              isOpen={true}
              onClose={() => setShowModal(null)}
              onUpload={handleZipUpload}
            />
          )}

          {profiloCaricato && showModal === "import-summary" && (
            <ImportSummaryModal
              isOpen={true}
              onClose={() => setShowModal(null)}
              summary={importSummary}
            />
          )}

          {showModal === "add-cliente" && (
            <AddClienteModal
              isOpen={true}
              onClose={() => setShowModal(null)}
              newCliente={newCliente}
              setNewCliente={setNewCliente}
              onAdd={async () => {
                if (!newCliente.nome) return;

                await addCliente({
                  ...newCliente,
                  id: Date.now().toString(),
                  nome: newCliente.nome,
                  piva: newCliente.piva || "",
                  email: newCliente.email || "",
                });
                setNewCliente({ nome: "", piva: "", email: "" });
                setShowModal(null);
                showToast("Cliente aggiunto!");
              }}
            />
          )}

          {showModal === "edit-cliente" && (
            <EditClienteModal
              isOpen={true}
              onClose={() => setShowModal(null)}
              cliente={editingCliente}
              setCliente={setEditingCliente}
              onUpdate={async () => {
                if (!editingCliente) return;

                await updateCliente(conStoricoTariffe(editingCliente, editingCliente.rateHistory ?? getStoricoTariffe(editingCliente)));
                setEditingCliente(null);
                setShowModal(null);
                showToast("Cliente aggiornato!");
              }}
            />
          )}

          {showModal === "add-work" && (
            <AddWorkLogModal
              isOpen={true}
              onClose={() => setShowModal(null)}
              selectedDate={selectedDate}
              newWorkLog={newWorkLog}
              setNewWorkLog={setNewWorkLog}
              clienti={clientiWithMisc}
              onAdd={async () => {
                if (
                  !selectedDate ||
                  !newWorkLog.clienteId ||
                  newWorkLog.quantita === undefined
                )
                  return;

                const workLog = {
                  id: Date.now().toString(),
                  clienteId: newWorkLog.clienteId,
                  data: selectedDate,
                  tipo: newWorkLog.tipo || "ore",
                  quantita: newWorkLog.quantita,
                  note: newWorkLog.note || "",
                };

                await addWorkLog(workLog);
                setNewWorkLog({
                  clienteId: "",
                  quantita: undefined,
                  tipo: "ore",
                  note: "",
                });
                setShowModal(null);
                showToast("Lavoro registrato!");
              }}
            />
          )}

          {showModal === "import" && (
            <ImportBackupModal
              isOpen={true}
              onClose={() => setShowModal(null)}
              onImport={handleImport}
            />
          )}

          {showModal === "edit-work" && (
            <EditWorkLogModal
              isOpen={true}
              onClose={() => setShowModal(null)}
              workLog={editingWorkLog}
              setWorkLog={setEditingWorkLog}
              clienti={clientiWithMisc}
              onUpdate={async () => {
                if (!editingWorkLog) return;

                await updateWorkLog(editingWorkLog);
                setEditingWorkLog(null);
                setShowModal(null);
                showToast("Attività aggiornata!");
              }}
            />
          )}

          {showModal === "edit-data-incasso" && (
            <EditDataIncassoModal
              isOpen={true}
              onClose={() => setShowModal(null)}
              fattura={editingFattura}
              setFattura={setEditingFattura}
              onUpdate={async () => {
                if (!editingFattura) return;

                await updateFattura(editingFattura);
                setEditingFattura(null);
                setShowModal(null);
                showToast("Data incasso aggiornata!");
              }}
            />
          )}

          {showModal === "manage-services" && (
            <ManageServicesModal
              isOpen={true}
              onClose={() => setShowModal(null)}
            />
          )}

          {showModal === "nuova-fattura" && (
            <NuovaFatturaModal
              isOpen={true}
              onClose={() => setShowModal(null)}
            />
          )}

          {showModal === "scadenze-detail" && (
            <ScadenzaDetailModal
              isOpen={true}
              onClose={() => setShowModal(null)}
              selectedDate={selectedScadenzeDate}
            />
          )}

          {showModal === "calendar-day" && (
            <CalendarDayModal
              isOpen={true}
              onClose={() => setShowModal(null)}
              selectedDate={selectedDate}
              newWorkLog={newWorkLog}
              setNewWorkLog={setNewWorkLog}
              clienti={clientiWithMisc}
              onAddWorkLog={async () => {
                if (
                  !selectedDate ||
                  !newWorkLog.clienteId ||
                  newWorkLog.quantita === undefined
                )
                  return;

                const workLog = {
                  id: Date.now().toString(),
                  clienteId: newWorkLog.clienteId,
                  data: selectedDate,
                  tipo: newWorkLog.tipo || "ore",
                  quantita: newWorkLog.quantita,
                  note: newWorkLog.note || "",
                };

                await addWorkLog(workLog);
                setNewWorkLog({
                  clienteId: "",
                  quantita: undefined,
                  tipo: "ore",
                  note: "",
                });
                setShowModal(null);
                showToast("Lavoro registrato!");
              }}
              initialTab={selectedScadenzeDate ? "scadenze" : "lavoro"}
            />
          )}
        </Suspense>}

        {toast && <Toast toast={toast} />}
      </div>
    </>
  );
}

export default function ForfettarioApp() {
  return (
    <AppProvider>
      <ForfettarioAppInner />
    </AppProvider>
  );
}
