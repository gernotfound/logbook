import { useId, useRef } from 'react';
import { Pencil, X } from 'lucide-react';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap';
import { useScrollLock } from '../../hooks/useScrollLock';
import { formatSleepTime } from '../../lib/utils/date';
import type { MeasurementHistoryDay } from '../../types';
import { dayLabel } from '../../lib/utils/historyCalendar';
import { hasMeasurementData } from './dataHistoryFormatting';
import { MeasurementValues } from './MeasurementValues';

interface DataHistoryDetailProps {
    day: MeasurementHistoryDay;
    onClose: () => void;
    onSelectEdit?: (day: MeasurementHistoryDay) => void;
}

// Mount the modal lifecycle only while open so focus returns to its actual trigger.
export default function DataHistoryDetail({ day, onClose, onSelectEdit }: DataHistoryDetailProps) {
    const titleId = useId();
    const dialogRef = useRef<HTMLElement>(null);
    const closeButtonRef = useRef<HTMLButtonElement>(null);
    const formattedSleep = formatSleepTime(day.sleepHours);
    useScrollLock();
    useModalFocusTrap({ containerRef: dialogRef, initialFocusRef: closeButtonRef, onEscape: onClose });

    return (
        <div className="data-detail-layer">
            <button
                className="data-detail-backdrop"
                tabIndex={-1}
                type="button"
                onClick={onClose}
                aria-label="Chiudi dettaglio"
            />
            <section ref={dialogRef} className="data-detail-sheet" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
                <div className="data-detail-head">
                    <div>
                        <h2 id={titleId}>Dettaglio dati</h2>
                        <p>
                            {dayLabel(day.date)}
                            {day.measurementTime ? ` · ${day.measurementTime}` : ''}
                        </p>
                    </div>
                    <button ref={closeButtonRef} type="button" className="data-icon-button" onClick={onClose} aria-label="Chiudi dettaglio">
                        <X size={20} aria-hidden="true" />
                    </button>
                </div>
                <div className="data-detail-scroll">
                    <div className="data-detail-grid">
                        <MeasurementValues day={day} />
                        {formattedSleep && <div><strong>{formattedSleep}</strong><span>Sonno</span></div>}
                    </div>
                </div>
                <div className="data-action-row">
                    <button type="button" className="btn" onClick={onClose}>Chiudi</button>
                    {onSelectEdit && hasMeasurementData(day) && (
                        <button
                            type="button"
                            className="btn btn-primary"
                            onClick={() => {
                                onClose();
                                onSelectEdit(day);
                            }}
                        >
                            <Pencil size={16} aria-hidden="true" /> Modifica
                        </button>
                    )}
                </div>
            </section>
        </div>
    );
}
