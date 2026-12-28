/** An entry left open when the app closed: said plainly, with one way back in. */
export function UnfinishedInput({ children, disabled = false, onResume }: {
    children: string; disabled?: boolean; onResume: () => void;
}) {
    return <div className="unfinished-input">
        <p role="status">{children}</p>
        <button type="button" className="btn" disabled={disabled} onClick={onResume}>Riprendi</button>
    </div>;
}
