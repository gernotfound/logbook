import { createElement, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from '../../src/App';
import ErrorBoundary from '../../src/components/UI/ErrorBoundary';
import { GuestOnlyAuthProvider } from '../../src/contexts/GuestOnlyAuthProvider';
import { KindeAccountSessionProvider } from '../../src/contexts/auth/KindeAccountSessionProvider';
import '../../src/styles/global.css';

const root = document.getElementById('root');
if (!root) throw new Error('Missing Kinde candidate application root');

createRoot(root).render(createElement(StrictMode, null,
    createElement(ErrorBoundary, null,
        createElement(GuestOnlyAuthProvider, null,
            createElement(KindeAccountSessionProvider, { mode: 'fitness', children: createElement(App) }),
        ),
    ),
));
