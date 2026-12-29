import { create } from "zustand";

interface OrgState {
  organizationId: string | null;
  setOrganizationId: (id: string | null) => void;
}

const key = "kairo.org";
export const useOrg = create<OrgState>((set) => ({
  organizationId: localStorage.getItem(key),
  setOrganizationId: (organizationId) => {
    if (organizationId) localStorage.setItem(key, organizationId);
    else localStorage.removeItem(key);
    set({ organizationId });
  },
}));
