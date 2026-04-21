import type { OverlayHandle } from "@mariozechner/pi-tui";

export type ChangeKind = "created" | "modified" | "deleted";
export type DiffOpKind = "equal" | "add" | "remove";
export type ActivePane = "files" | "viewer";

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

export interface PersistedState {
	version: 2;
	sidebarVisible: boolean;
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
}

export interface SharedState {
	lastCycle: LastPromptCycle | null;
	sidebarVisible: boolean;
	focusRequested: boolean;
	promptPreview: string;
	workspaceSnapshot: import("./snapshot").WorkspaceSnapshot | null;
	cycleBeforeFiles: Map<string, import("./snapshot").SnapshotEntry>;
	cycleAfterFiles: Map<string, import("./snapshot").SnapshotEntry>;
	pendingTrackedFiles: Map<string, string>;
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
