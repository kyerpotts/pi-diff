import type { ExtensionAPI, Theme } from "@mariozechner/pi-coding-agent";
import type { OverlayHandle, TUI } from "@mariozechner/pi-tui";
import { Key } from "@mariozechner/pi-tui";
import { buildSelfTestCycle } from "./harness";
import { DiffSidebarComponent } from "./sidebar";
import { diffSnapshots, snapshotWorkspace } from "./snapshot";
import {
	MIN_OVERLAY_HEIGHT,
	OVERLAY_BOTTOM_MARGIN,
	OVERLAY_MAX_HEIGHT,
	OVERLAY_MIN_WIDTH,
	OVERLAY_WIDTH,
	STATE_ENTRY_TYPE,
	type PersistedState,
	type SharedState,
} from "./types";
import { summarizePrompt } from "./utils";

export default function (pi: ExtensionAPI) {
	const state: SharedState = {
		lastCycle: null,
		sidebarVisible: false,
		focusRequested: false,
		promptPreview: "",
		startSnapshot: null,
		handle: null,
		component: null,
		requestRender: null,
	};

	function persistState() {
		const payload: PersistedState = {
			version: 2,
			sidebarVisible: state.sidebarVisible,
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
		return `${theme.fg("accent", "Δ ")}${files} ${theme.fg("dim", "(")}${stats}${theme.fg("dim", ") • ctrl+alt+d")}`;
	}

	function ensureSidebar(ctx: { hasUI: boolean; ui: { custom: Function; theme: Theme } }) {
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

	function showSidebar(ctx: { hasUI: boolean; ui: { custom: Function; theme: Theme } }, focus: boolean) {
		if (!ctx.hasUI) return;
		state.sidebarVisible = true;
		state.focusRequested = focus;
		ensureSidebar(ctx);
		state.handle?.setHidden(false);
		if (focus) {
			state.handle?.focus();
			state.focusRequested = false;
		}
		persistState();
		state.requestRender?.();
	}

	function hideSidebar() {
		state.sidebarVisible = false;
		state.focusRequested = false;
		state.handle?.setHidden(true);
		state.handle?.unfocus();
		persistState();
		state.requestRender?.();
	}

	pi.on("session_start", async (_event, ctx) => {
		state.lastCycle = null;
		state.sidebarVisible = false;
		state.focusRequested = false;
		state.promptPreview = "";
		state.startSnapshot = null;
		state.handle = null;
		state.component = null;
		state.requestRender = null;

		for (const entry of ctx.sessionManager.getBranch()) {
			if (entry.type !== "custom" || entry.customType !== STATE_ENTRY_TYPE) continue;
			const data = entry.data as PersistedState | undefined;
			if (!data || data.version !== 2) continue;
			state.lastCycle = data.lastCycle ?? null;
			state.sidebarVisible = data.sidebarVisible ?? false;
		}

		ctx.ui.setStatus("pi-diff", updateStatus(ctx.ui.theme));
		if (state.sidebarVisible && ctx.hasUI) {
			showSidebar(ctx, false);
		}
	});

	pi.on("session_shutdown", async () => {
		state.startSnapshot = null;
		state.handle = null;
		state.component = null;
		state.requestRender = null;
	});

	pi.on("before_agent_start", async (event, ctx) => {
		state.promptPreview = summarizePrompt(event.prompt);
		state.startSnapshot = await snapshotWorkspace(ctx.cwd);
	});

	pi.on("agent_end", async (_event, ctx) => {
		const files = diffSnapshots(state.startSnapshot, await snapshotWorkspace(ctx.cwd));
		state.startSnapshot = null;
		const totalAdditions = files.reduce((sum, file) => sum + file.additions, 0);
		const totalRemovals = files.reduce((sum, file) => sum + file.removals, 0);
		state.lastCycle = {
			timestamp: Date.now(),
			promptPreview: state.promptPreview,
			files,
			totalAdditions,
			totalRemovals,
		};
		persistState();
		ctx.ui.setStatus("pi-diff", updateStatus(ctx.ui.theme));
		state.component?.resetForNewCycle();
		state.requestRender?.();
		if (files.length > 0 && ctx.hasUI) {
			showSidebar(ctx, false);
		}
	});

	pi.registerCommand("diff-sidebar", {
		description: "Toggle the recent edit diff sidebar",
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
		description: "Focus or unfocus the recent edit diff sidebar",
		handler: async (_args, ctx) => {
			if (state.handle?.isFocused()) {
				state.handle.unfocus();
				state.requestRender?.();
				ctx.ui.notify("Diff sidebar unfocused", "info");
				return;
			}
			showSidebar(ctx, true);
			ctx.ui.notify("Diff sidebar focused", "info");
		},
	});

	pi.registerShortcut(Key.ctrlAlt("d"), {
		description: "Toggle recent edit diff sidebar",
		handler: async (ctx) => {
			if (state.sidebarVisible) {
				hideSidebar();
				return;
			}
			showSidebar(ctx, false);
		},
	});

	pi.registerShortcut(Key.ctrlShiftAlt("d"), {
		description: "Focus or unfocus recent edit diff sidebar",
		handler: async (ctx) => {
			if (state.handle?.isFocused()) {
				state.handle.unfocus();
				state.requestRender?.();
				return;
			}
			showSidebar(ctx, true);
		},
	});

	pi.registerCommand("diff-sidebar-selftest", {
		description: "Load a synthetic diff cycle to test viewer rendering",
		handler: async (_args, ctx) => {
			state.lastCycle = buildSelfTestCycle();
			persistState();
			ctx.ui.setStatus("pi-diff", updateStatus(ctx.ui.theme));
			state.component?.resetForNewCycle();
			showSidebar(ctx, true);
			ctx.ui.notify("Loaded pi-diff self test", "info");
		},
	});
}
