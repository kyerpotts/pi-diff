import type { ExtensionAPI, Theme } from "@mariozechner/pi-coding-agent";
import { matchesKey, type OverlayHandle, type TUI } from "@mariozechner/pi-tui";
import { buildSelfTestCycle } from "./harness.ts";
import { loadGitDiff } from "./git.ts";
import { startGitDiffPollWorker } from "./git-poll.ts";
import { DiffSidebarComponent } from "./sidebar.ts";
import { collectChangedPaths, diffSnapshots, setSnapshotEntry, snapshotFile, snapshotWorkspace } from "./snapshot.ts";
import {
	MIN_OVERLAY_HEIGHT,
	OVERLAY_BOTTOM_MARGIN,
	OVERLAY_MAX_HEIGHT,
	OVERLAY_MIN_WIDTH,
	OVERLAY_WIDTH,
	STATE_ENTRY_TYPE,
	type GitDiffState,
	type PersistedState,
	type SharedState,
	type SidebarView,
} from "./types.ts";
import { resolveToolPath, summarizePrompt } from "./utils.ts";

const NON_MUTATING_TOOLS = new Set([
	"read",
	"find",
	"grep",
	"ls",
	"web_search",
	"code_search",
	"fetch_content",
	"get_search_content",
	"questionnaire",
]);

const RUNTIME_GUARD_KEY = "__piDiffRuntimeGuard__";
const PRIMARY_ACCESS_SHORTCUT = "ctrl+.";
const SECONDARY_TOGGLE_SHORTCUT = "ctrl+alt+d";
const FOCUS_MAIN_UI_SHORTCUT = "ctrl+h";
const FOCUS_SIDEBAR_SHORTCUT = "ctrl+l";
const GIT_DIFF_POLL_INTERVAL_MS = 500;

type GuardedGlobal = typeof globalThis & {
	__piDiffRuntimeGuard__?: object;
};

type PersistedStateEntry = {
	version?: number;
	sidebarVisible?: boolean;
	activeView?: SidebarView;
	gitDiffPollingEnabled?: boolean;
	lastCycle?: PersistedState["lastCycle"];
};

type SidebarContext = {
	cwd: string;
	hasUI: boolean;
	ui: {
		custom: Function;
		theme: Theme;
		onTerminalInput: (handler: (data: string) => { consume?: boolean; data?: string } | undefined) => () => void;
	};
};

export default function (pi: ExtensionAPI) {
	const guardedGlobal = globalThis as GuardedGlobal;
	const runtimeGuardToken = {};
	if (guardedGlobal[RUNTIME_GUARD_KEY]) {
		return;
	}
	guardedGlobal[RUNTIME_GUARD_KEY] = runtimeGuardToken;
	const state: SharedState = {
		lastCycle: null,
		gitDiff: createGitDiffState(),
		activeView: "prompt-cycle",
		gitDiffPollingEnabled: true,
		sidebarVisible: false,
		focusRequested: false,
		promptPreview: "",
		cycleGeneration: 0,
		workspaceSnapshot: null,
		cycleBeforeFiles: new Map(),
		cycleAfterFiles: new Map(),
		pendingTrackedFiles: new Map(),
		workspaceBaselineQueued: false,
		pendingWorkspaceSync: Promise.resolve(),
		pendingWorkspaceSyncError: null,
		gitDiffRevision: 1,
		gitDiffLoadedRevision: 0,
		pendingGitDiffRefresh: null,
		gitDiffPollingHandle: null,
		currentCwd: "",
		handle: null,
		component: null,
		requestRender: null,
	};
	let stopTerminalHotkeys: (() => void) | null = null;

	function ensureTerminalHotkeys(ctx: SidebarContext) {
		if (!ctx.hasUI) return;
		stopTerminalHotkeys?.();
		stopTerminalHotkeys = ctx.ui.onTerminalInput((data) => handleTerminalHotkey(data, ctx));
	}

	function persistState() {
		const payload: PersistedState = {
			version: 4,
			sidebarVisible: state.sidebarVisible,
			activeView: state.activeView,
			gitDiffPollingEnabled: state.gitDiffPollingEnabled,
			lastCycle: state.lastCycle,
		};
		pi.appendEntry(STATE_ENTRY_TYPE, payload);
	}

	function updateStatus(theme: Theme) {
		const cycle = state.lastCycle;
		if (!cycle || cycle.files.length === 0) {
			return theme.fg("dim", "Δ no file changes in last prompt cycle");
		}

		const files = theme.fg("text", `${cycle.files.length} file${cycle.files.length === 1 ? "" : "s"}`);
		const stats = `${theme.fg("toolDiffAdded", `+${cycle.totalAdditions}`)} ${theme.fg("toolDiffRemoved", `-${cycle.totalRemovals}`)}`;
		return `${theme.fg("accent", "Δ ")}${files} ${theme.fg("dim", "(")}${stats}${theme.fg("dim", `) • ${PRIMARY_ACCESS_SHORTCUT}`)}`;
	}

	function ensureSidebar(ctx: SidebarContext) {
		if (!ctx.hasUI || state.handle) return;

		void ctx.ui.custom<void>(
			(tui: TUI, theme: Theme, _keybindings: unknown, _done: (value: void) => void) => {
				state.component = new DiffSidebarComponent(tui, theme, state, {
					onRequestRender: () => tui.requestRender(),
					onCloseFocus: () => {
						state.handle?.unfocus();
						state.focusRequested = false;
						tui.requestRender();
					},
					onSelectView: (view: SidebarView) => {
						void selectView(state.currentCwd, view);
					},
					onRefreshGitDiff: () => {
						void refreshGitDiff(state.currentCwd, true);
					},
					onToggleGitDiffPolling: () => {
						void setGitDiffPollingEnabled(state.currentCwd, !state.gitDiffPollingEnabled);
					},
				});
				state.requestRender = () => tui.requestRender();
				return state.component;
			},
			{
				overlay: true,
				overlayOptions: {
					anchor: "top-right",
					width: OVERLAY_WIDTH,
					minWidth: OVERLAY_MIN_WIDTH,
					maxHeight: OVERLAY_MAX_HEIGHT,
					margin: { top: 0, right: 0, bottom: OVERLAY_BOTTOM_MARGIN, left: 0 },
					visible: (termWidth: number, termHeight: number) => termWidth >= 110 && termHeight >= MIN_OVERLAY_HEIGHT,
					nonCapturing: true,
				},
				onHandle: (handle: OverlayHandle) => {
					state.handle = handle;
					handle.setHidden(!state.sidebarVisible);
					if (state.focusRequested) {
						handle.focus();
						state.focusRequested = false;
					}
				},
			},
		);
	}

	function showSidebar(ctx: SidebarContext, focus: boolean) {
		if (!ctx.hasUI) return;
		ensureTerminalHotkeys(ctx);
		state.currentCwd = ctx.cwd;
		state.sidebarVisible = true;
		state.focusRequested = focus;
		ensureSidebar(ctx);
		state.handle?.setHidden(false);
		if (focus) {
			state.handle?.focus();
			state.focusRequested = false;
		}
		persistState();
		syncGitDiffPolling(ctx.cwd);
		state.requestRender?.();
		if (state.activeView === "git-diff") {
			void refreshGitDiff(ctx.cwd);
		}
	}

	function hideSidebar() {
		state.sidebarVisible = false;
		state.focusRequested = false;
		state.handle?.setHidden(true);
		state.handle?.unfocus();
		persistState();
		syncGitDiffPolling(state.currentCwd);
		state.requestRender?.();
	}

	function focusSidebar(ctx: SidebarContext) {
		ensureTerminalHotkeys(ctx);
		if (!state.sidebarVisible) {
			showSidebar(ctx, true);
			return;
		}
		state.currentCwd = ctx.cwd;
		state.focusRequested = true;
		ensureSidebar(ctx);
		state.handle?.setHidden(false);
		if (state.handle) {
			state.handle.focus();
			state.focusRequested = false;
		}
		state.requestRender?.();
	}

	function unfocusSidebar() {
		if (!state.handle?.isFocused()) return false;
		state.handle.unfocus();
		state.focusRequested = false;
		state.requestRender?.();
		return true;
	}

	function toggleSidebarVisibility(ctx: SidebarContext) {
		if (state.sidebarVisible) {
			hideSidebar();
			return;
		}
		focusSidebar(ctx);
	}

	function handleTerminalHotkey(data: string, ctx: SidebarContext) {
		const sidebarCtx: SidebarContext = {
			...ctx,
			cwd: state.currentCwd || ctx.cwd,
		};

		if (matchesKey(data, PRIMARY_ACCESS_SHORTCUT)) {
			toggleSidebarVisibility(sidebarCtx);
			return { consume: true };
		}
		if (!state.sidebarVisible) return;
		if (matchesKey(data, FOCUS_SIDEBAR_SHORTCUT)) {
			focusSidebar(sidebarCtx);
			return { consume: true };
		}
		if (matchesKey(data, FOCUS_MAIN_UI_SHORTCUT) && unfocusSidebar()) {
			return { consume: true };
		}
	}

	function toggleSidebarFocus(ctx: SidebarContext) {
		if (unfocusSidebar()) {
			return;
		}
		focusSidebar(ctx);
	}

	function resetCycleTracking() {
		state.cycleGeneration += 1;
		state.cycleBeforeFiles.clear();
		state.cycleAfterFiles.clear();
		state.pendingTrackedFiles.clear();
		state.workspaceBaselineQueued = false;
		state.pendingWorkspaceSync = Promise.resolve();
		state.pendingWorkspaceSyncError = null;
	}

	function markGitDiffDirty() {
		state.gitDiffRevision += 1;
	}

	function stopGitDiffPolling() {
		const handle = state.gitDiffPollingHandle;
		if (!handle) return;
		state.gitDiffPollingHandle = null;
		state.pendingGitDiffRefresh = null;
		void handle.stop();
	}

	function syncGitDiffPolling(cwd: string) {
		state.currentCwd = cwd;
		const shouldRunWorker = state.sidebarVisible && state.activeView === "git-diff" && state.currentCwd !== "";
		if (!shouldRunWorker) {
			stopGitDiffPolling();
			return;
		}
		if (
			state.gitDiffPollingHandle?.cwd === state.currentCwd
			&& state.gitDiffPollingHandle.pollingEnabled === state.gitDiffPollingEnabled
		) {
			return;
		}
		stopGitDiffPolling();
		const workerCwd = state.currentCwd;
		state.gitDiffPollingHandle = startGitDiffPollWorker({
			cwd: workerCwd,
			intervalMs: GIT_DIFF_POLL_INTERVAL_MS,
			pollingEnabled: state.gitDiffPollingEnabled,
			onUpdate: (gitDiff) => {
				if (state.gitDiffPollingHandle?.cwd !== workerCwd) return;
				state.gitDiff = gitDiff;
				state.gitDiffLoadedRevision = state.gitDiffRevision;
				state.pendingGitDiffRefresh = null;
				state.requestRender?.();
			},
			onError: (error) => {
				if (state.gitDiffPollingHandle?.cwd !== workerCwd) return;
				state.gitDiff = createGitDiffState("error", {
					message: error.message,
					timestamp: Date.now(),
				});
				state.pendingGitDiffRefresh = null;
				stopGitDiffPolling();
				state.requestRender?.();
			},
		});
	}

	async function refreshGitDiff(cwd: string, force = false) {
		if (!cwd) return;
		state.currentCwd = cwd;
		syncGitDiffPolling(cwd);
		if (force) {
			markGitDiffDirty();
		}
		const worker = state.gitDiffPollingHandle;
		if (worker?.cwd === cwd) {
			state.gitDiff = {
				...state.gitDiff,
				status: "loading",
				message: state.gitDiff.files.length > 0 ? state.gitDiff.message : null,
			};
			state.requestRender?.();
			state.pendingGitDiffRefresh = worker.requestRefresh().catch(async () => {
				await ensureGitDiff(cwd);
			});
			await state.pendingGitDiffRefresh;
			return;
		}
		await ensureGitDiff(cwd);
	}

	async function setGitDiffPollingEnabled(cwd: string, enabled: boolean) {
		state.currentCwd = cwd;
		state.gitDiffPollingEnabled = enabled;
		persistState();
		syncGitDiffPolling(cwd);
		state.requestRender?.();
		if (state.sidebarVisible && state.activeView === "git-diff") {
			await refreshGitDiff(cwd, true);
		}
	}

	async function ensureGitDiff(cwd: string) {
		state.currentCwd = cwd;
		if (
			state.pendingGitDiffRefresh ||
			(state.gitDiffLoadedRevision === state.gitDiffRevision &&
				(state.gitDiff.status === "ready" || state.gitDiff.status === "not_repo"))
		) {
			return state.pendingGitDiffRefresh ?? Promise.resolve();
		}

		const targetRevision = state.gitDiffRevision;
		state.gitDiff = {
			...state.gitDiff,
			status: "loading",
			message: state.gitDiff.files.length > 0 ? state.gitDiff.message : null,
		};
		state.requestRender?.();

		const refresh = loadGitDiff(cwd)
			.then((gitDiff) => {
				state.gitDiff = gitDiff;
				state.gitDiffLoadedRevision = targetRevision;
			})
			.catch((error) => {
				state.gitDiff = createGitDiffState("error", {
					message: error instanceof Error ? error.message : String(error),
					timestamp: Date.now(),
				});
				state.gitDiffLoadedRevision = targetRevision;
			})
			.finally(() => {
				if (state.pendingGitDiffRefresh === refresh) {
					state.pendingGitDiffRefresh = null;
				}
				state.requestRender?.();
				if (state.gitDiffLoadedRevision !== state.gitDiffRevision && state.activeView === "git-diff" && state.sidebarVisible) {
					void ensureGitDiff(cwd);
				}
			});

		state.pendingGitDiffRefresh = refresh;
		return refresh;
	}

	async function selectView(cwd: string, view: SidebarView) {
		state.currentCwd = cwd;
		const changed = state.activeView !== view;
		state.activeView = view;
		persistState();
		syncGitDiffPolling(cwd);
		if (changed) {
			state.component?.resetForViewSwitch();
		}
		state.requestRender?.();
		if (view === "git-diff") {
			await refreshGitDiff(cwd);
		}
	}

	function isTrackedFileMutation(toolName: string) {
		return toolName === "write" || toolName === "edit";
	}

	function mayMutateWorkspace(toolName: string) {
		if (isTrackedFileMutation(toolName)) return false;
		return !NON_MUTATING_TOOLS.has(toolName);
	}

	async function captureTrackedFileBefore(cwd: string, absolutePath: string) {
		if (state.cycleBeforeFiles.has(absolutePath) || state.cycleAfterFiles.has(absolutePath)) return;
		const current = await snapshotFile(cwd, absolutePath);
		setSnapshotEntry(state.cycleBeforeFiles, absolutePath, current);
		setSnapshotEntry(state.cycleAfterFiles, absolutePath, current);
		if (state.workspaceSnapshot) {
			setSnapshotEntry(state.workspaceSnapshot.files, absolutePath, current);
		}
	}

	async function refreshTrackedFile(cwd: string, absolutePath: string) {
		const current = await snapshotFile(cwd, absolutePath);
		setSnapshotEntry(state.cycleAfterFiles, absolutePath, current);
		if (state.workspaceSnapshot) {
			setSnapshotEntry(state.workspaceSnapshot.files, absolutePath, current);
		}
	}

	async function syncWorkspaceMutation(cwd: string, generation: number) {
		const beforeSnapshot = state.workspaceSnapshot;
		const after = await snapshotWorkspace(cwd);
		if (generation !== state.cycleGeneration) return;
		if (!beforeSnapshot) {
			state.workspaceSnapshot = after;
			return;
		}
		const before = { files: new Map(beforeSnapshot.files) };

		for (const absolutePath of collectChangedPaths(before, after)) {
			if (!state.cycleBeforeFiles.has(absolutePath) && !state.cycleAfterFiles.has(absolutePath)) {
				setSnapshotEntry(state.cycleBeforeFiles, absolutePath, before.files.get(absolutePath) ?? null);
			}
			setSnapshotEntry(state.cycleAfterFiles, absolutePath, after.files.get(absolutePath) ?? null);
		}

		state.workspaceSnapshot = after;
	}

	function enqueueWorkspaceSync(cwd: string, onFinally?: () => void) {
		const generation = state.cycleGeneration;
		state.pendingWorkspaceSync = state.pendingWorkspaceSync
			.then(async () => {
				await syncWorkspaceMutation(cwd, generation);
			})
			.catch((error) => {
				if (generation === state.cycleGeneration) {
					state.pendingWorkspaceSyncError = error as Error;
				}
			})
			.finally(() => {
				if (generation === state.cycleGeneration) {
					onFinally?.();
				}
			});
	}

	function maybeQueueWorkspaceBaseline(cwd: string) {
		if (state.workspaceSnapshot || state.workspaceBaselineQueued) return;
		state.workspaceBaselineQueued = true;
		enqueueWorkspaceSync(cwd, () => {
			state.workspaceBaselineQueued = false;
		});
	}

	function scheduleWorkspaceSync(cwd: string) {
		enqueueWorkspaceSync(cwd);
	}

	pi.on("session_start", async (_event, ctx) => {
		state.lastCycle = null;
		state.gitDiff = createGitDiffState();
		state.activeView = "prompt-cycle";
		state.gitDiffPollingEnabled = true;
		state.sidebarVisible = false;
		state.focusRequested = false;
		state.promptPreview = "";
		state.workspaceSnapshot = null;
		state.gitDiffRevision = 1;
		state.gitDiffLoadedRevision = 0;
		state.pendingGitDiffRefresh = null;
		state.gitDiffPollingHandle = null;
		state.currentCwd = ctx.cwd;
		resetCycleTracking();
		state.handle = null;
		state.component = null;
		state.requestRender = null;
		stopTerminalHotkeys?.();
		stopTerminalHotkeys = null;

		for (const entry of ctx.sessionManager.getBranch()) {
			if (entry.type !== "custom" || entry.customType !== STATE_ENTRY_TYPE) continue;
			const data = entry.data as PersistedStateEntry | undefined;
			if (!data || (data.version !== 2 && data.version !== 3 && data.version !== 4)) continue;
			state.lastCycle = data.lastCycle ?? null;
			state.sidebarVisible = data.sidebarVisible ?? false;
			state.activeView = data.version && data.version >= 3 && data.activeView === "git-diff" ? "git-diff" : "prompt-cycle";
			state.gitDiffPollingEnabled = data.version === 4 ? (data.gitDiffPollingEnabled ?? true) : true;
		}

		if (ctx.hasUI) {
			ensureTerminalHotkeys(ctx);
		}
		ctx.ui.setStatus("pi-diff", updateStatus(ctx.ui.theme));
		if (state.sidebarVisible && ctx.hasUI) {
			showSidebar(ctx, false);
		}
	});

	pi.on("session_shutdown", async () => {
		if (guardedGlobal[RUNTIME_GUARD_KEY] === runtimeGuardToken) {
			delete guardedGlobal[RUNTIME_GUARD_KEY];
		}
		stopTerminalHotkeys?.();
		stopTerminalHotkeys = null;
		stopGitDiffPolling();
		state.workspaceSnapshot = null;
		state.gitDiff = createGitDiffState();
		state.pendingGitDiffRefresh = null;
		state.currentCwd = "";
		resetCycleTracking();
		state.handle = null;
		state.component = null;
		state.requestRender = null;
	});

	pi.on("before_agent_start", async (event) => {
		state.promptPreview = summarizePrompt(event.prompt);
		resetCycleTracking();
	});

	pi.on("tool_call", async (event, ctx) => {
		state.currentCwd = ctx.cwd;
		syncGitDiffPolling(ctx.cwd);
		if (isTrackedFileMutation(event.toolName)) {
			const absolutePath = resolveToolPath(ctx.cwd, event.input.path as string);
			await captureTrackedFileBefore(ctx.cwd, absolutePath);
			state.pendingTrackedFiles.set(event.toolCallId, absolutePath);
			return;
		}

		if (mayMutateWorkspace(event.toolName)) {
			return;
		}
	});

	pi.on("tool_result", async (event, ctx) => {
		state.currentCwd = ctx.cwd;
		syncGitDiffPolling(ctx.cwd);
		if (isTrackedFileMutation(event.toolName)) {
			const absolutePath = state.pendingTrackedFiles.get(event.toolCallId)
				?? resolveToolPath(ctx.cwd, event.input.path as string);
			state.pendingTrackedFiles.delete(event.toolCallId);
			await refreshTrackedFile(ctx.cwd, absolutePath);
			maybeQueueWorkspaceBaseline(ctx.cwd);
			markGitDiffDirty();
			if (state.activeView === "git-diff" && state.sidebarVisible) {
				void refreshGitDiff(ctx.cwd);
			}
			return;
		}

		if (mayMutateWorkspace(event.toolName)) {
			scheduleWorkspaceSync(ctx.cwd);
			markGitDiffDirty();
			if (state.activeView === "git-diff" && state.sidebarVisible) {
				void refreshGitDiff(ctx.cwd);
			}
		}
	});

	pi.on("agent_end", async (_event, ctx) => {
		state.currentCwd = ctx.cwd;
		syncGitDiffPolling(ctx.cwd);
		await state.pendingWorkspaceSync;
		if (state.pendingWorkspaceSyncError && ctx.hasUI) {
			ctx.ui.notify("pi-diff workspace sync failed; diff may be incomplete", "warning");
		}
		const files = diffSnapshots(
			{ files: state.cycleBeforeFiles },
			{ files: state.cycleAfterFiles },
		);
		const totalAdditions = files.reduce((sum, file) => sum + file.additions, 0);
		const totalRemovals = files.reduce((sum, file) => sum + file.removals, 0);
		state.lastCycle = {
			timestamp: Date.now(),
			promptPreview: state.promptPreview,
			files,
			totalAdditions,
			totalRemovals,
		};
		resetCycleTracking();
		persistState();
		ctx.ui.setStatus("pi-diff", updateStatus(ctx.ui.theme));
		state.component?.resetForNewCycle();
		state.requestRender?.();
		if (files.length > 0 && ctx.hasUI && state.activeView === "prompt-cycle") {
			showSidebar(ctx, false);
		}
		if (state.activeView === "git-diff" && state.sidebarVisible) {
			void refreshGitDiff(ctx.cwd);
		}
	});

	pi.registerCommand("diff-sidebar", {
		description: "Toggle the diff sidebar",
		handler: async (_args, ctx) => {
			if (state.sidebarVisible) {
				hideSidebar();
				ctx.ui.notify("Diff sidebar hidden", "info");
				return;
			}
			showSidebar(ctx, false);
			ctx.ui.notify("Diff sidebar shown", "info");
		},
	});

	pi.registerCommand("diff-sidebar-focus", {
		description: "Focus or unfocus the diff sidebar",
		handler: async (_args, ctx) => {
			const wasFocused = state.handle?.isFocused() ?? false;
			toggleSidebarFocus(ctx);
			ctx.ui.notify(wasFocused ? "Diff sidebar unfocused" : "Diff sidebar focused", "info");
		},
	});

	pi.registerCommand("diff-sidebar-view", {
		description: "Select the prompt-cycle or git-diff tab",
		handler: async (args, ctx) => {
			const raw = String(args[0] ?? "").toLowerCase();
			if (raw !== "prompt" && raw !== "prompt-cycle" && raw !== "git" && raw !== "git-diff") {
				ctx.ui.notify("Usage: /diff-sidebar-view prompt|git", "warning");
				return;
			}
			const view: SidebarView = raw.startsWith("git") ? "git-diff" : "prompt-cycle";
			showSidebar(ctx, false);
			await selectView(ctx.cwd, view);
			ctx.ui.notify(view === "git-diff" ? "Switched to Git diff" : "Switched to prompt-cycle diff", "info");
		},
	});

	pi.registerCommand("diff-sidebar-refresh", {
		description: "Refresh the git diff view immediately",
		handler: async (_args, ctx) => {
			showSidebar(ctx, false);
			await refreshGitDiff(ctx.cwd, true);
			ctx.ui.notify("Git diff refreshed", "info");
		},
	});

	pi.registerCommand("diff-sidebar-live-poll", {
		description: "Enable, disable, or toggle live polling for the git diff tab",
		handler: async (args, ctx) => {
			const raw = String(args[0] ?? "toggle").toLowerCase();
			if (raw !== "on" && raw !== "off" && raw !== "toggle") {
				ctx.ui.notify("Usage: /diff-sidebar-live-poll on|off|toggle", "warning");
				return;
			}
			const next = raw === "toggle" ? !state.gitDiffPollingEnabled : raw === "on";
			await setGitDiffPollingEnabled(ctx.cwd, next);
			ctx.ui.notify(next ? "Git diff live polling enabled" : "Git diff live polling disabled", "info");
		},
	});

	pi.registerShortcut(SECONDARY_TOGGLE_SHORTCUT, {
		description: "Toggle diff sidebar",
		handler: async (ctx) => {
			if (state.sidebarVisible) {
				hideSidebar();
				return;
			}
			showSidebar(ctx, false);
		},
	});

	pi.registerShortcut(PRIMARY_ACCESS_SHORTCUT, {
		description: "Toggle diff sidebar (opening focuses it)",
		handler: async (ctx) => {
			toggleSidebarVisibility(ctx);
		},
	});

	pi.registerCommand("diff-sidebar-selftest", {
		description: "Load a synthetic diff cycle to test viewer rendering",
		handler: async (_args, ctx) => {
			state.lastCycle = buildSelfTestCycle();
			state.activeView = "prompt-cycle";
			persistState();
			ctx.ui.setStatus("pi-diff", updateStatus(ctx.ui.theme));
			state.component?.resetForNewCycle();
			showSidebar(ctx, true);
			ctx.ui.notify("Loaded pi-diff self test", "info");
		},
	});
}

function createGitDiffState(status: GitDiffState["status"] = "idle", overrides: Partial<GitDiffState> = {}): GitDiffState {
	return {
		status,
		repoRoot: null,
		timestamp: null,
		message: null,
		files: [],
		totalAdditions: 0,
		totalRemovals: 0,
		...overrides,
	};
}
