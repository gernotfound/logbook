import App from '../../src/App';
import { initializeApp } from '../../src/appBootstrap';
import ErrorBoundary from '../../src/components/UI/ErrorBoundary';
import { GuestOnlyAuthProvider } from '../../src/contexts/GuestOnlyAuthProvider';
import { KindeAccountSessionProvider } from '../../src/contexts/auth/KindeAccountSessionProvider';
import '../../src/styles/global.css';

void initializeApp(
    <ErrorBoundary>
        <GuestOnlyAuthProvider>
            <KindeAccountSessionProvider mode="fitness" guestTransferIssuerOrigin="https://synthetic-kinde.example">
                <App />
            </KindeAccountSessionProvider>
        </GuestOnlyAuthProvider>
    </ErrorBoundary>,
);
