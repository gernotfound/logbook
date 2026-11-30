import React from 'react';
import { useAppStore } from '../../store/useAppStore';
import { BottomNavContent, type BottomNavProps } from './BottomNavContent';

/** Guest adapter: the Kinde realm imports only the store-free presentation. */
export const BottomNav: React.FC<BottomNavProps> = React.memo(props => {
  const hasNutritionConflict = useAppStore(state => !!state.userData?.pendingConflicts?.nutritionPlanning);
  return <BottomNavContent {...props} hasNutritionConflict={hasNutritionConflict} />;
});
export default BottomNav;
