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
  setAuthSession: (session: AuthSession) => void;
  clearAuthSession: () => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  userId: null,
  email: null,
  role: null,
  isAuthenticated: false,

  setAuthSession: (session: AuthSession) =>
    set({
      userId: session.userId,
      email: session.email,
      role: session.role,
      isAuthenticated: true,
    }),

  clearAuthSession: () =>
    set({
      userId: null,
      email: null,
      role: null,
      isAuthenticated: false,
    }),
}));
