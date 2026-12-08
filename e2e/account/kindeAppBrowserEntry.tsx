import * as React from 'react';
import { createRoot } from 'react-dom/client';
import App from '../../src/App';
import ErrorBoundary from '../../src/components/UI/ErrorBoundary';
import { GuestOnlyAuthProvider } from '../../src/contexts/GuestOnlyAuthProvider';
import { KindeAccountSessionProvider } from '../../src/contexts/auth/KindeAccountSessionProvider';
import '../../src/styles/global.css';

const root = document.getElementById('root');
if (!root) throw new Error('Missing Kinde candidate application root');

createRoot(root).render(
    <React.StrictMode>
        <ErrorBoundary>
            <GuestOnlyAuthProvider>
                <KindeAccountSessionProvider mode="fitness" guestTransferIssuerOrigin="https://synthetic-kinde.example">
                    <App />
                </KindeAccountSessionProvider>
            </GuestOnlyAuthProvider>
        </ErrorBoundary>
    </React.StrictMode>,
);
