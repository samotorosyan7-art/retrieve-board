import { CalculatorIcon, ScaleIcon } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

/** A team's workspace: its own boards and tasks (migration 027). Only admins can switch between them. */
export type TeamId = 'legal' | 'accounting';

export interface Team {
  id: TeamId;
  name: string;
  /** Shown under the firm name in the sidebar. */
  tagline: string;
  icon: LucideIcon;
  /** The workspace accent (switcher, sidebar marker, active nav). */
  color: string;
}

export const TEAMS: Team[] = [
  { id: 'legal', name: 'Legal', tagline: 'Legal & Tax · Yerevan', icon: ScaleIcon, color: '#C8A951' },
  { id: 'accounting', name: 'Accounting', tagline: 'Accounting · Yerevan', icon: CalculatorIcon, color: '#38BDF8' },
];

export const DEFAULT_TEAM: TeamId = 'legal';

export const teamById = (id: TeamId) => TEAMS.find(t => t.id === id) ?? TEAMS[0];
