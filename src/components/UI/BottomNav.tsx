import React, { useEffect, useRef } from 'react';
import { Dumbbell, Utensils, Home, Activity } from 'lucide-react';

interface BottomNavProps {
  activeTab: string;
  setActiveTab: (tab: string) => void;
}

/** Navigation shared by guest and account: no owner or storage dependency. */
const BottomNav: React.FC<BottomNavProps> = React.memo(({
  activeTab, setActiveTab,
}) => {
  const navRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const root = document.documentElement;
    const updateHeight = () => root.style.setProperty('--nav-occupied-height', `${nav.getBoundingClientRect().height}px`);
    updateHeight();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updateHeight);
    observer?.observe(nav);
    window.addEventListener('resize', updateHeight);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', updateHeight);
      root.style.removeProperty('--nav-occupied-height');
    };
  }, []);

  return (
  <nav
    ref={navRef}
    className="bottom-nav safe-bottom"
    aria-label="Navigazione principale"
    style={{ position: 'fixed', bottom: 0, left: 0, right: 0, width: '100%', zIndex: 10000 }}
  >
    <div className="nav-container" aria-label="Sezioni dell'applicazione">
      <button type="button" aria-label="Home" aria-current={activeTab === 'home' ? 'page' : undefined} className={'nav-item ' + (activeTab === 'home' ? 'active' : '')} onClick={() => setActiveTab('home')}>
        <span className="nav-icon-shell" aria-hidden="true"><Home size={24} /></span><span>Home</span>
      </button>
      <button type="button" aria-label="Allenamento" aria-current={activeTab === 'training' ? 'page' : undefined} className={'nav-item ' + (activeTab === 'training' ? 'active' : '')} onClick={() => setActiveTab('training')}>
        <span className="nav-icon-shell" aria-hidden="true"><Dumbbell size={24} /></span><span>Allenamento</span>
      </button>
      <button type="button" aria-label="Nutrizione" aria-current={activeTab === 'nutrition' ? 'page' : undefined} className={'nav-item ' + (activeTab === 'nutrition' ? 'active' : '')} onClick={() => setActiveTab('nutrition')} style={{ position: 'relative' }}>
        <span className="nav-icon-shell" aria-hidden="true"><Utensils size={24} /></span>
        <span>Nutrizione</span>
      </button>
      <button type="button" aria-label="Dati e statistiche" aria-current={activeTab === 'data' ? 'page' : undefined} className={'nav-item ' + (activeTab === 'data' ? 'active' : '')} onClick={() => setActiveTab('data')}>
        <span className="nav-icon-shell" aria-hidden="true"><Activity size={24} /></span><span>Dati</span>
      </button>
    </div>
  </nav>
  );
});

BottomNav.displayName = 'BottomNav';

export default BottomNav;
