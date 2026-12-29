import { create } from 'zustand';

export type UserRole = 'owner' | 'member';

export interface AuthSession {
  userId: string;
  email: string | null;
  role: UserRole;
}

export interface AuthState {
  userId: string | null;
  email: string | null;
  role: UserRole | null;
  isAuthenticated: boolean;
  isOfflineSession: boolean;
  setAuthSession: (session: AuthSession, options?: { offline?: boolean }) => void;
  clearAuthSession: () => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  userId: null,
  email: null,
  role: null,
  isAuthenticated: false,
  isOfflineSession: false,

  setAuthSession: (session: AuthSession, options?: { offline?: boolean }) =>
    set({
      userId: session.userId,
      email: session.email,
      role: session.role,
      isAuthenticated: true,
      isOfflineSession: Boolean(options?.offline),
    }),

  clearAuthSession: () =>
    set({
      userId: null,
      email: null,
      role: null,
      isAuthenticated: false,
      isOfflineSession: false,
    }),
}));
