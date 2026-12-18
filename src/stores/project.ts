import { create } from "zustand";
import {
  createProject as ipcCreateProject,
  deleteProject as ipcDeleteProject,
  duplicateProject as ipcDuplicateProject,
  listProjects as ipcListProjects,
  renameProject as ipcRenameProject,
} from "@/lib/ipc";
import type { ProjectDetail, ProjectSummary } from "@/types/canvas";

interface ProjectState {
  projects: ProjectSummary[];
  loading: boolean;
  error: string | null;
  activeProjectId: string | null;
  activeProjectName: string | null;
  fetchProjects: () => Promise<void>;
  createProject: (name: string) => Promise<ProjectDetail>;
  renameProject: (id: string, name: string) => Promise<void>;
  duplicateProject: (id: string) => Promise<void>;
  deleteProject: (id: string) => Promise<void>;
  setActiveProject: (id: string | null, name?: string | null) => void;
  updateSummaryMeta: (id: string, patch: Partial<ProjectSummary>) => void;
}

export const useProjectStore = create<ProjectState>((set, get) => ({
  projects: [],
  loading: false,
  error: null,
  activeProjectId: null,
  activeProjectName: null,

  fetchProjects: async () => {
    set({ loading: true, error: null });
    try {
      const projects = await ipcListProjects();
      set({ projects, loading: false });
    } catch (err) {
      set({ error: String(err), loading: false });
    }
  },

  createProject: async (name) => {
    const created = await ipcCreateProject(name);
    const summary: ProjectSummary = {
      id: created.id,
      name: created.name,
      coverPath: created.coverPath,
      nodeCount: 0,
      edgeCount: 0,
      schemaVersion: created.schemaVersion,
      createdAt: created.createdAt,
      updatedAt: created.updatedAt,
    };
    set((s) => ({ projects: [summary, ...s.projects], error: null }));
    return created;
  },

  renameProject: async (id, name) => {
    const updated = await ipcRenameProject(id, name);
    set((s) => ({
      projects: s.projects.map((p) => (p.id === id ? updated : p)),
      activeProjectName: s.activeProjectId === id ? updated.name : s.activeProjectName,
    }));
  },

  duplicateProject: async (id) => {
    const created = await ipcDuplicateProject(id);
    set((s) => ({ projects: [created, ...s.projects] }));
  },

  deleteProject: async (id) => {
    await ipcDeleteProject(id);
    const wasActive = get().activeProjectId === id;
    set((s) => ({
      projects: s.projects.filter((p) => p.id !== id),
      activeProjectId: wasActive ? null : s.activeProjectId,
      activeProjectName: wasActive ? null : s.activeProjectName,
    }));
  },

  setActiveProject: (activeProjectId, activeProjectName = null) =>
    set({ activeProjectId, activeProjectName }),

  updateSummaryMeta: (id, patch) =>
    set((s) => ({
      projects: s.projects
        .map((p) => (p.id === id ? { ...p, ...patch } : p))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    })),
}));
