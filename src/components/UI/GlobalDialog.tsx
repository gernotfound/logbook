import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useDialogStore } from '../../store/useDialogStore';
import { useAppStore } from '../../store/useAppStore';

export const GlobalDialog: React.FC = () => {
  const isOpen = useDialogStore(state => state.isOpen);
  const type = useDialogStore(state => state.type);
  const title = useDialogStore(state => state.title);
  const message = useDialogStore(state => state.message);
  const unsyncedReason = useDialogStore(state => state.unsyncedReason);
  const onConfirm = useDialogStore(state => state.onConfirm);
  const onCancel = useDialogStore(state => state.onCancel);
  const onAction = useDialogStore(state => state.onAction);
  const onInputConfirm = useDialogStore(state => state.onInputConfirm);
  const [passwordInput, setPasswordInput] = useState({ prompt: onInputConfirm, value: '' });
  // A queued password prompt can replace the previous owner without unmounting.
  // Only the active prompt's input may be submitted.
  const promptValue = passwordInput.prompt === onInputConfirm ? passwordInput.value : '';
  const setPromptValue = (value: string) => setPasswordInput({ prompt: onInputConfirm, value });

  const syncHealth = useAppStore(state => state.syncHealth);
  const hasConflicts = useAppStore(state => !!state.userData?.pendingConflicts);
  const syncing = useAppStore(state => state.syncing);
  const hasWorkout = useAppStore(state => !!state.localWorkout);
  const overlayRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);


  useEffect(() => {
    if (!isOpen || !overlayRef.current || !boxRef.current) return;
    const overlay = overlayRef.current;
    const box = boxRef.current;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const siblings = Array.from(document.body.children).filter((el): el is HTMLElement => el instanceof HTMLElement && el !== overlay);
    const previousInert = siblings.map(el => el.inert);
    siblings.forEach(el => { el.inert = true; });
    const focusable = () => Array.from(box.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex="0"]'));
    const buttons = focusable();
    (box.querySelector<HTMLElement>('[data-dialog-initial-focus="true"]') ?? buttons[0] ?? box).focus();
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (type === 'password-prompt') setPasswordInput({ prompt: onInputConfirm, value: '' });
        onCancel();
      } else if (event.key === 'Tab') {
        // This capture-phase trap takes precedence over focus traps in underlying modals.
        event.stopPropagation();
        const elements = focusable();
        const first = elements[0] ?? box;
        const last = elements[elements.length - 1] ?? box;
        if (event.shiftKey && (document.activeElement === first || !box.contains(document.activeElement))) {
          event.preventDefault(); last.focus();
        } else if (!event.shiftKey && (document.activeElement === last || !box.contains(document.activeElement))) {
          event.preventDefault(); first.focus();
        }
      }
    };
    document.addEventListener('keydown', handleKey, true);
    return () => {
      document.removeEventListener('keydown', handleKey, true);
      siblings.forEach((el, index) => { el.inert = previousInert[index]; });
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [isOpen, onCancel, onInputConfirm, type]);

  if (!isOpen) return null;

  return createPortal(
    <div ref={overlayRef} className="dialog-overlay ui-global-dialog-backdrop" style={{ position: "fixed", top: 0, left: 0, right: 0, bottom: 0, display: "flex", justifyContent: "center", alignItems: "center", zIndex: 100001 }}>
      <div
        ref={boxRef}
        tabIndex={-1}
        className="dialog-box card safe-top safe-bottom ui-global-dialog-panel"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="global-dialog-title"
        aria-describedby="global-dialog-message"
        style={{ width: "90%", maxWidth: "25rem", maxHeight: "90vh", overflowY: "auto", padding: "1.5625rem", textAlign: "center", animation: "fadeIn 0.2s ease-out" }}
      >
        <h2 id="global-dialog-title" className="ui-global-dialog-title" style={{ margin: "0 0 0.9375rem 0" }}>{title}</h2>

        {type === 'password-prompt' ? (
          <div style={{ display: "flex", flexDirection: "column", gap: "0.9375rem", textAlign: "left" }}>
            <p id="global-dialog-message" style={{ margin: 0, lineHeight: "1.5" }}>{message}</p>
            <label htmlFor="global-dialog-password" style={{ fontWeight: 600 }}>Password attuale</label>
            <input
              id="global-dialog-password"
              data-dialog-initial-focus="true"
              type="password"
              autoComplete="current-password"
              value={promptValue}
              onChange={(event) => setPromptValue(event.target.value)}
              style={{ width: "100%", boxSizing: "border-box", fontSize: "16px" }}
            />
            <div style={{ display: "flex", gap: "0.9375rem", justifyContent: "center" }}>
              <button
                className="btn btn-secondary"
                onClick={() => {
                  setPromptValue('');
                  onCancel();
                }}
                style={{ flex: 1, padding: "0.75rem" }}
              >
                Annulla
              </button>
              <button
                className="btn btn-primary"
                disabled={!promptValue}
                onClick={() => {
                  const value = promptValue;
                  setPromptValue('');
                  onInputConfirm?.(value);
                }}
                style={{ flex: 1, padding: "0.75rem" }}
              >
                Conferma
              </button>
            </div>
          </div>
        ) : type === 'unsynced-data-logout' ? (() => {
          const isSafeNow = syncHealth === 'synced' && !syncing && !hasConflicts && !hasWorkout;

          if (isSafeNow) {
            return (
              <div style={{ display: "flex", flexDirection: "column", gap: "0.9375rem" }}>
                <p id="global-dialog-message" className="ui-global-dialog-success-message" style={{ marginBottom: "0.9375rem", lineHeight: "1.5", whiteSpace: "pre-wrap", textAlign: "center", fontWeight: "bold" }}>
                  Sincronizzazione completata con successo!
                </p>
                <button
                  className="btn btn-primary ui-global-dialog-safe-exit"

                  onClick={() => onAction?.('safe-exit')}
                >
                  Esci in sicurezza
                </button>
                <button
                  data-dialog-initial-focus="true"
                  className="btn ui-global-dialog-cancel-action"

                  onClick={() => onAction?.('cancel')}
                >
                  Annulla
                </button>
              </div>
            );
          }

          return (
            <div style={{ display: "flex", flexDirection: "column", gap: "0.9375rem" }}>
              <p id="global-dialog-message" className="ui-global-dialog-message" style={{ marginBottom: "0.9375rem", lineHeight: "1.5", whiteSpace: "pre-wrap", textAlign: "left" }}>
                {unsyncedReason === 'offline' && "Ci sono modifiche salvate localmente ma non ancora sincronizzate con il server (sei offline o la connessione è lenta)."}
                {unsyncedReason === 'rejected' && "Alcune modifiche sono state rifiutate dal server. Controlla i permessi o riprova l'accesso."}
                {unsyncedReason === 'failed' && "Errore imprevisto durante la sincronizzazione. I dati locali non sono salvati sul cloud."}
                {unsyncedReason === 'conflict' && "C'è un conflitto non risolto tra i dati locali e quelli del server."}
                {"\n\nSe esci ora, queste modifiche andranno perse."}
              </p>

              <button
                className="btn ui-global-dialog-secondary-action"

                onClick={() => onAction?.('export')}
              >
                Esporta backup locale (JSON)
              </button>
              <button
                className="btn btn-secondary ui-global-dialog-danger-action"

                onClick={() => onAction?.('force-exit')}
              >
                Esci comunque (Perdi modifiche)
              </button>
              <button
                data-dialog-initial-focus="true"
                className="btn ui-global-dialog-cancel-action"

                onClick={() => onAction?.('cancel')}
              >
                Annulla e attendi
              </button>
            </div>
          );
        })() : (
          <>
            <p id="global-dialog-message" className="ui-global-dialog-message" style={{ marginBottom: "1.5625rem", lineHeight: "1.5", whiteSpace: "pre-wrap", textAlign: "left" }}>
              {message}
            </p>

            <div style={{ display: "flex", gap: "0.9375rem", justifyContent: "center" }}>
              {type === 'confirm' && (
                <button
                  data-dialog-initial-focus="true"
                  className="btn btn-secondary ui-global-dialog-secondary-action"
                  onClick={onCancel}
                  style={{ flex: 1, padding: "0.75rem" }}
                >
                  Annulla
                </button>
              )}
              <button
                className="btn btn-primary"
                onClick={onConfirm}
                style={{ flex: 1, padding: "0.75rem" }}
              >
                {type === 'confirm' ? 'Conferma' : 'OK'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>, document.body
  );
};
