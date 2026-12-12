import { useState } from 'react';
import { ChevronRight, Pencil, Ruler, Trash2 } from 'lucide-react';
import { formatItalianDate } from '../../lib/utils/date';
import type { MeasurementHistoryDay } from '../../types';
import { ContextMenu } from '../UI/ContextMenu';
import DataHistoryDetail from './DataHistoryDetail';
import { hasMeasurementData, recordSummary } from './dataHistoryFormatting';

interface DataHistoryRecordCardProps {
    day: MeasurementHistoryDay;
    editingDate: string | null;
    canOpenDetail: boolean;
    isActive?: boolean;
    onSelectEdit?: (day: MeasurementHistoryDay) => void;
    onDeleteMeasurement?: (date: string) => void;
}

export default function DataHistoryRecordCard({
    day, editingDate, canOpenDetail, isActive = true, onSelectEdit, onDeleteMeasurement,
}: DataHistoryRecordCardProps) {
    // The detail belongs to this mounted record. Removing/replacing the record
    // unmounts the dialog, so a later sync cannot resurrect an obsolete intent.
    const [detailOpen, setDetailOpen] = useState(false);
    const measurement = hasMeasurementData(day);
    const title = measurement
        ? `Misurazione${day.measurementTime ? ' · ' + day.measurementTime : ''}`
        : 'Dati giornalieri';

    return (
        <>
            <article className={`history-record-card${editingDate === day.date ? ' editing' : ''}`}>
                <button
                    className="history-record-open"
                    type="button"
                    aria-label={`Apri dettaglio del ${formatItalianDate(day.date)}`}
                    disabled={!canOpenDetail}
                    onClick={() => setDetailOpen(true)}
                >
                    <span className="history-record-icon" aria-hidden="true"><Ruler size={20} /></span>
                    <span className="history-record-copy">
                        <span className="history-record-name">{title}</span>
                        <span className="history-record-info">{recordSummary(day)}</span>
                    </span>
                    <ChevronRight size={18} aria-hidden="true" />
                </button>
                {canOpenDetail && (
                    <div className="history-record-menu">
                        <ContextMenu items={[
                            {
                                label: 'Vedi dettaglio',
                                icon: <Ruler size={16} />,
                                onClick: () => setDetailOpen(true),
                            },
                            {
                                label: 'Modifica misurazione',
                                icon: <Pencil size={16} />,
                                hidden: !measurement || !onSelectEdit,
                                onClick: () => onSelectEdit?.(day),
                            },
                            {
                                label: 'Elimina misurazione',
                                icon: <Trash2 size={16} />,
                                variant: 'danger',
                                hidden: !measurement || !onDeleteMeasurement,
                                onClick: () => onDeleteMeasurement?.(day.date),
                            },
                        ]} />
                    </div>
                )}
            </article>
            {/* Hidden keep-alive views must release the modal's focus and body scroll locks. */}
            {isActive && detailOpen && canOpenDetail && (
                <DataHistoryDetail
                    day={day}
                    onClose={() => setDetailOpen(false)}
                    onSelectEdit={onSelectEdit}
                />
            )}
        </>
    );
}
