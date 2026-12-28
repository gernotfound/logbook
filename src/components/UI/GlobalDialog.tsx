import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useDialogStore } from '../../store/useDialogStore';

export const GlobalDialog: React.FC = () => {
  const isOpen = useDialogStore(state => state.isOpen);
  const type = useDialogStore(state => state.type);
  const title = useDialogStore(state => state.title);
  const message = useDialogStore(state => state.message);
  const labels = useDialogStore(state => state.labels);
  const onConfirm = useDialogStore(state => state.onConfirm);
  const onCancel = useDialogStore(state => state.onCancel);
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
  }, [isOpen, onCancel, type]);

  if (!isOpen) return null;

  return createPortal(
    <div ref={overlayRef} className="dialog-overlay ui-global-dialog-1" style={{ position: "fixed", top: 0, left: 0, right: 0, bottom: 0, display: "flex", justifyContent: "center", alignItems: "center", zIndex: 100001 }}>
      <div
        ref={boxRef}
        tabIndex={-1}
        className="dialog-box card safe-top safe-bottom ui-global-dialog-2"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="global-dialog-title"
        aria-describedby="global-dialog-message"
        style={{ width: "90%", maxWidth: "25rem", maxHeight: "90vh", overflowY: "auto", padding: "1.5625rem", textAlign: "center", animation: "fadeIn 0.2s ease-out" }}
      >
        <h2 id="global-dialog-title" className="ui-global-dialog-3" style={{ margin: "0 0 0.9375rem 0" }}>{title}</h2>

        <p id="global-dialog-message" className="ui-global-dialog-11" style={{ marginBottom: "1.5625rem", lineHeight: "1.5", whiteSpace: "pre-wrap", textAlign: "left" }}>
          {message}
        </p>

        <div style={{ display: "flex", gap: "0.9375rem", justifyContent: "center" }}>
          {type === 'confirm' && (
            <button
              data-dialog-initial-focus="true"
              className="btn btn-secondary"
              onClick={onCancel}
              style={{ flex: 1, padding: "0.75rem" }}
            >
              {labels.cancel}
            </button>
          )}
          <button
            className="btn btn-primary"
            onClick={onConfirm}
            style={{ flex: 1, padding: "0.75rem" }}
          >
            {type === 'confirm' ? labels.confirm : 'OK'}
          </button>
        </div>
      </div>
    </div>, document.body
  );
};
