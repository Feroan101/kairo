import { create } from "zustand";

interface AuthState {
  token: string | null;
  user: { id: string; email: string; displayName: string } | null;
  setAuth: (token: string, user: { id: string; email: string; displayName: string }) => void;
  clear: () => void;
}

const key = "kairo.auth";

function load(): Pick<AuthState, "token" | "user"> {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return { token: null, user: null };
    return JSON.parse(raw) as Pick<AuthState, "token" | "user">;
  } catch {
    return { token: null, user: null };
  }
}

export const useAuth = create<AuthState>((set) => ({
  ...load(),
  setAuth: (token, user) => {
    localStorage.setItem(key, JSON.stringify({ token, user }));
    set({ token, user });
  },
  clear: () => {
    localStorage.removeItem(key);
    set({ token: null, user: null });
  },
}));
