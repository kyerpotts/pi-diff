import type { OverlayHandle } from "@mariozechner/pi-tui";

export type ChangeKind = "created" | "modified" | "deleted";
export type DiffOpKind = "equal" | "add" | "remove";
export type ActivePane = "files" | "viewer";
export type SidebarView = "prompt-cycle" | "git-diff";
export type GitDiffStatus = "idle" | "loading" | "ready" | "not_repo" | "error";

export interface InlineDiffLine {
	kind: DiffOpKind;
	oldLine?: number;
	newLine?: number;
	text: string;
}

export interface FileChange {
	path: string;
	kind: ChangeKind;
	additions: number;
	removals: number;
	approximate: boolean;
	inlineLines: InlineDiffLine[];
}

export interface LastPromptCycle {
	timestamp: number;
	promptPreview: string;
	files: FileChange[];
	totalAdditions: number;
	totalRemovals: number;
}

export interface GitDiffState {
	status: GitDiffStatus;
	repoRoot: string | null;
	timestamp: number | null;
	message: string | null;
	files: FileChange[];
	totalAdditions: number;
	totalRemovals: number;
}

export interface PersistedState {
	version: 4;
	sidebarVisible: boolean;
	activeView: SidebarView;
	gitDiffPollingEnabled: boolean;
	lastCycle: LastPromptCycle | null;
}

export interface DiffOp {
	kind: DiffOpKind;
	text: string;
}

export interface ReferencedOp extends DiffOp {
	oldBefore: number;
	newBefore: number;
	oldLine?: number;
	newLine?: number;
}

export interface DiffBuildResult {
	additions: number;
	removals: number;
	approximate: boolean;
	inlineLines: InlineDiffLine[];
}

export interface SidebarComponentRef {
	resetForNewCycle(): void;
	resetForViewSwitch(): void;
}

export interface GitDiffPollingHandle {
	cwd: string;
	pollingEnabled: boolean;
	requestRefresh(): Promise<void>;
	stop(): Promise<void>;
}

export interface SharedState {
	lastCycle: LastPromptCycle | null;
	gitDiff: GitDiffState;
	activeView: SidebarView;
	gitDiffPollingEnabled: boolean;
	sidebarVisible: boolean;
	focusRequested: boolean;
	promptPreview: string;
	cycleGeneration: number;
	workspaceSnapshot: import("./snapshot").WorkspaceSnapshot | null;
	cycleBeforeFiles: Map<string, import("./snapshot").SnapshotEntry>;
	cycleAfterFiles: Map<string, import("./snapshot").SnapshotEntry>;
	pendingTrackedFiles: Map<string, string>;
	workspaceBaselineQueued: boolean;
	pendingWorkspaceSync: Promise<void>;
	pendingWorkspaceSyncError: Error | null;
	gitDiffRevision: number;
	gitDiffLoadedRevision: number;
	pendingGitDiffRefresh: Promise<void> | null;
	gitDiffPollingHandle: GitDiffPollingHandle | null;
	currentCwd: string;
	handle: OverlayHandle | null;
	component: SidebarComponentRef | null;
	requestRender: (() => void) | null;
}

export const STATE_ENTRY_TYPE = "pi-diff-sidebar-state";
export const OVERLAY_MIN_WIDTH = 50;
export const OVERLAY_WIDTH = "50%";
export const OVERLAY_MAX_HEIGHT = "100%";
export const OVERLAY_BOTTOM_MARGIN = 6;
export const MAX_PRECISE_DIFF_LINES = 8_000;
export const MAX_FALLBACK_DIFF_CELLS = 1_000_000;
export const MIN_OVERLAY_HEIGHT = 14;
