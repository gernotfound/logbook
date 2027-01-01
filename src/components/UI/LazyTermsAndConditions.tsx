import { lazy, Suspense, useRef } from 'react';
import { X } from 'lucide-react';
import { useScrollLock } from '../../hooks/useScrollLock';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap';

const TermsAndConditions = lazy(() =>
    import('../../pages/TermsAndConditions').then(module => ({ default: module.TermsAndConditions })),
);

/** Holds the legal overlay, scroll lock and focus trap until the terms chunk arrives. */
function TermsAndConditionsFallback({ onClose }: { onClose: () => void }) {
    useScrollLock();
    const dialogRef = useRef<HTMLDivElement>(null);
    const closeButtonRef = useRef<HTMLButtonElement>(null);
    useModalFocusTrap({ containerRef: dialogRef, initialFocusRef: closeButtonRef, onEscape: onClose });
    return (
        <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label="Caricamento termini in corso"
            tabIndex={-1}
            className="legal-document-overlay"
            style={{ zIndex: 100000 }}
        >
            <div className="legal-document-sheet">
                <div className="legal-document-header">
                    <p role="status">Caricamento termini in corso</p>
                    <button
                        ref={closeButtonRef}
                        type="button"
                        className="btn-icon"
                        onClick={onClose}
                        aria-label="Chiudi termini"
                    >
                        <X size={20} aria-hidden="true" />
                        <span>Chiudi</span>
                    </button>
                </div>
            </div>
        </div>
    );
}

/** Loads the terms document only when a screen actually opens it. */
export function LazyTermsAndConditions({ onClose }: { onClose: () => void }) {
    return (
        <Suspense fallback={<TermsAndConditionsFallback onClose={onClose} />}>
            <TermsAndConditions onClose={onClose} />
        </Suspense>
    );
}
