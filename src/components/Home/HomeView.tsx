import { useHomeView } from '../../hooks/useHomeView';
import { useAppStore } from '../../store/useAppStore';
import { HomeDashboard } from './HomeDashboard';

interface HomeViewProps {
  onNavigate: (view: string) => void;
  onOpenSettings?: () => void;
  isActive?: boolean;
}

const HomeView = ({ onNavigate, onOpenSettings, isActive = true }: HomeViewProps) => {
  const homeState = useHomeView(isActive);
  const activeWorkout = useAppStore(state => state.localWorkout);
  
  if (homeState.loading) {
      return <div className="view-section active">
        <div className="home-chart-loading" role="status">
          <div className="spinner" />
          <span className="text-sm home-muted">Recupero dei dati in corso...</span>
        </div>
      </div>;
  }

  return <HomeDashboard state={homeState} activeWorkout={activeWorkout} onNavigate={onNavigate}
    onOpenSettings={onOpenSettings} isActive={isActive} />;
};

export default HomeView;
