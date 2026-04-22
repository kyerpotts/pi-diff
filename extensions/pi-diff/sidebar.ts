import type { Theme } from "@mariozechner/pi-coding-agent";
import type { Component, TUI } from "@mariozechner/pi-tui";
import { Key, matchesKey, truncateToWidth, visibleWidth } from "@mariozechner/pi-tui";
import { renderViewerDiff } from "./diff.ts";
import { MIN_OVERLAY_HEIGHT, OVERLAY_BOTTOM_MARGIN, type ActivePane, type FileChange, type SharedState, type SidebarView } from "./types.ts";

export class DiffSidebarComponent implements Component {
	private activePane: ActivePane = "files";
	private selectedFileIndex = 0;
	private fileScroll = 0;
	private viewerScroll = 0;

	constructor(
		private tui: TUI,
		private theme: Theme,
		private state: SharedState,
		private callbacks: {
			onRequestRender: () => void;
			onCloseFocus: () => void;
			onSelectView: (view: SidebarView) => void;
			onRefreshGitDiff: () => void;
			onToggleGitDiffPolling: () => void;
		},
	) {}

	resetForNewCycle() {
		this.selectedFileIndex = 0;
		this.fileScroll = 0;
		this.viewerScroll = 0;
		this.activePane = "files";
	}

	resetForViewSwitch() {
		this.selectedFileIndex = 0;
		this.fileScroll = 0;
		this.viewerScroll = 0;
		this.activePane = "files";
	}

	handleInput(data: string): void {
		this.syncSelection();
		const files = this.getActiveFiles();
		const bodyHeight = this.getBodyHeight();
		const fileViewport = Math.max(1, bodyHeight - 2);
		const viewerViewport = Math.max(1, bodyHeight - 1);
		const lower = data.toLowerCase();

		if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("h"))) {
			this.callbacks.onCloseFocus();
			return;
		}

		if (data === "1" || lower === "p") {
			this.callbacks.onSelectView("prompt-cycle");
			return;
		}
		if (data === "2" || lower === "g") {
			this.callbacks.onSelectView("git-diff");
			return;
		}
		if (data === "[") {
			this.callbacks.onSelectView(this.state.activeView === "prompt-cycle" ? "git-diff" : "prompt-cycle");
			return;
		}
		if (data === "]") {
			this.callbacks.onSelectView(this.state.activeView === "prompt-cycle" ? "git-diff" : "prompt-cycle");
			return;
		}

		if ((lower === "r") && this.state.activeView === "git-diff") {
			this.callbacks.onRefreshGitDiff();
			return;
		}
		if ((lower === "a") && this.state.activeView === "git-diff") {
			this.callbacks.onToggleGitDiffPolling();
			return;
		}

		if (matchesKey(data, Key.tab)) {
			this.activePane = this.activePane === "files" ? "viewer" : "files";
			this.callbacks.onRequestRender();
			return;
		}
		if (matchesKey(data, Key.left)) {
			this.activePane = "files";
			this.callbacks.onRequestRender();
			return;
		}
		if (matchesKey(data, Key.right) || matchesKey(data, Key.enter)) {
			this.activePane = "viewer";
			this.callbacks.onRequestRender();
			return;
		}

		if (this.activePane === "files") {
			if (files.length === 0) return;
			if (matchesKey(data, Key.up)) this.selectFile(this.selectedFileIndex - 1, fileViewport);
			if (matchesKey(data, Key.down)) this.selectFile(this.selectedFileIndex + 1, fileViewport);
			if (matchesKey(data, Key.pageUp)) this.selectFile(this.selectedFileIndex - fileViewport, fileViewport);
			if (matchesKey(data, Key.pageDown)) this.selectFile(this.selectedFileIndex + fileViewport, fileViewport);
			if (matchesKey(data, Key.home)) this.selectFile(0, fileViewport);
			if (matchesKey(data, Key.end)) this.selectFile(files.length - 1, fileViewport);
			this.callbacks.onRequestRender();
			return;
		}

		const selected = files[this.selectedFileIndex];
		if (!selected) return;
		const renderedDiffLines = renderViewerDiff(selected.inlineLines);
		const maxViewerScroll = Math.max(0, renderedDiffLines.length - viewerViewport);
		if (matchesKey(data, Key.up)) this.viewerScroll = Math.max(0, this.viewerScroll - 1);
		if (matchesKey(data, Key.down)) this.viewerScroll = Math.min(maxViewerScroll, this.viewerScroll + 1);
		if (matchesKey(data, Key.pageUp)) this.viewerScroll = Math.max(0, this.viewerScroll - viewerViewport);
		if (matchesKey(data, Key.pageDown)) this.viewerScroll = Math.min(maxViewerScroll, this.viewerScroll + viewerViewport);
		if (matchesKey(data, Key.home)) this.viewerScroll = 0;
		if (matchesKey(data, Key.end)) this.viewerScroll = maxViewerScroll;
		this.callbacks.onRequestRender();
	}

	render(width: number): string[] {
		this.syncSelection();
		const totalHeight = this.getOverlayHeight();
		const innerWidth = Math.max(1, width - 2);
		const bodyHeight = this.getBodyHeight();
		const files = this.getActiveFiles();
		const viewerOnly = this.activePane === "viewer";
		const filePaneWidth = viewerOnly ? 0 : this.getFilePaneWidth(innerWidth);
		const separatorWidth = viewerOnly ? 0 : 1;
		const viewerWidth = Math.max(16, innerWidth - filePaneWidth - separatorWidth);
		const leftLines = viewerOnly ? [] : this.buildFilePane(filePaneWidth, bodyHeight);
		const rightLines = this.buildViewerPane(viewerWidth, bodyHeight);
		const lines: string[] = [];
		const activeSummary = this.getActiveSummary();

		const headerTitle = this.theme.fg("accent", this.theme.bold("Workspace diff sidebar"));
		const focusState = this.state.handle?.isFocused() ? this.theme.fg("warning", " focused") : this.theme.fg("dim", " passive");

		lines.push(this.theme.fg("border", `╭${"─".repeat(innerWidth)}╮`));
		lines.push(this.row(innerWidth, `${headerTitle}${focusState}`));
		lines.push(this.row(innerWidth, this.renderTabs(innerWidth)));
		lines.push(this.row(innerWidth, activeSummary.summary));
		lines.push(this.row(innerWidth, this.theme.fg("dim", activeSummary.detail)));
		lines.push(this.theme.fg("border", `├${"─".repeat(innerWidth)}┤`));

		for (let i = 0; i < bodyHeight; i++) {
			const right = rightLines[i] ?? "";
			if (viewerOnly) {
				lines.push(this.theme.fg("border", "│") + padToWidth(truncateToWidth(right, viewerWidth, "...", true), viewerWidth) + this.theme.fg("border", "│"));
				continue;
			}

			const left = leftLines[i] ?? "";
			lines.push(
				this.theme.fg("border", "│") +
				padToWidth(truncateToWidth(left, filePaneWidth, "...", true), filePaneWidth) +
				this.theme.fg("border", "│") +
				padToWidth(truncateToWidth(right, viewerWidth, "...", true), viewerWidth) +
				this.theme.fg("border", "│"),
			);
		}

		lines.push(this.theme.fg("border", `├${"─".repeat(innerWidth)}┤`));
		lines.push(this.row(innerWidth, this.theme.fg("dim", "1/P prompt • 2/G git • R refresh • A live poll • Tab/←/→ panes")));
		lines.push(this.row(innerWidth, this.theme.fg("dim", "↑↓ PgUp PgDn Home End • Ctrl+H/L focus • Ctrl+. hide • Esc unfocus")));
		lines.push(this.theme.fg("border", `╰${"─".repeat(innerWidth)}╯`));
		return lines.slice(0, totalHeight);
	}

	invalidate(): void {}

	private row(innerWidth: number, content: string) {
		return this.theme.fg("border", "│") + padToWidth(truncateToWidth(content, innerWidth, "...", true), innerWidth) + this.theme.fg("border", "│");
	}

	private getBodyHeight() {
		return Math.max(4, this.getOverlayHeight() - 10);
	}

	private getOverlayHeight() {
		return Math.max(MIN_OVERLAY_HEIGHT, this.tui.terminal.rows - OVERLAY_BOTTOM_MARGIN);
	}

	private getFilePaneWidth(innerWidth: number) {
		const ideal = Math.floor(innerWidth * 0.28);
		return clamp(24, ideal, Math.max(24, innerWidth - 24));
	}

	private getActiveFiles() {
		return this.state.activeView === "git-diff" ? this.state.gitDiff.files : (this.state.lastCycle?.files ?? []);
	}

	private getActiveSummary() {
		if (this.state.activeView === "prompt-cycle") {
			const cycle = this.state.lastCycle;
			if (!cycle) {
				return {
					summary: this.theme.fg("dim", "No tracked prompt cycle yet"),
					detail: "Prompt: —",
				};
			}
			if (cycle.files.length === 0) {
				return {
					summary: this.theme.fg("dim", "No file changes in last prompt cycle"),
					detail: `Prompt: ${cycle.promptPreview || "—"}`,
				};
			}
			return {
				summary:
					this.theme.fg("text", `${cycle.files.length} file${cycle.files.length === 1 ? "" : "s"}`) +
					` ${this.theme.fg("toolDiffAdded", `+${cycle.totalAdditions}`)} ${this.theme.fg("toolDiffRemoved", `-${cycle.totalRemovals}`)}`,
				detail: `Prompt: ${cycle.promptPreview || "—"}`,
			};
		}

		const gitDiff = this.state.gitDiff;
		if (gitDiff.status === "idle" || gitDiff.status === "loading") {
			const previousSummary = gitDiff.files.length > 0
				? `${gitDiff.files.length} file${gitDiff.files.length === 1 ? "" : "s"} ${this.theme.fg("toolDiffAdded", `+${gitDiff.totalAdditions}`)} ${this.theme.fg("toolDiffRemoved", `-${gitDiff.totalRemovals}`)}`
				: "No cached git diff yet";
			return {
				summary: this.theme.fg("warning", "Refreshing git diff…"),
				detail: `${previousSummary} ${this.theme.fg("dim", `• ${this.getGitDiffPollingLabel()}`)}`,
			};
		}
		if (gitDiff.status === "not_repo") {
			return {
				summary: this.theme.fg("dim", "No git repository detected"),
				detail: `${gitDiff.message ?? "Git diff is unavailable here."} ${this.theme.fg("dim", `• ${this.getGitDiffPollingLabel()}`)}`,
			};
		}
		if (gitDiff.status === "error") {
			return {
				summary: this.theme.fg("warning", "Git diff refresh failed"),
				detail: `${gitDiff.message ?? "Failed to load git diff."} ${this.theme.fg("dim", `• ${this.getGitDiffPollingLabel()}`)}`,
			};
		}
		if (gitDiff.files.length === 0) {
			return {
				summary: this.theme.fg("dim", gitDiff.message ?? "Working tree matches HEAD."),
				detail: `${gitDiff.repoRoot ? `Repo: ${gitDiff.repoRoot}` : "Repo: —"} ${this.theme.fg("dim", `• ${this.getGitDiffPollingLabel()}`)}`,
			};
		}
		return {
			summary:
				this.theme.fg("text", `${gitDiff.files.length} file${gitDiff.files.length === 1 ? "" : "s"}`) +
				` ${this.theme.fg("toolDiffAdded", `+${gitDiff.totalAdditions}`)} ${this.theme.fg("toolDiffRemoved", `-${gitDiff.totalRemovals}`)}`,
			detail: `${gitDiff.repoRoot ? `Repo: ${gitDiff.repoRoot}` : "Repo: —"} ${this.theme.fg("dim", `• ${this.getGitDiffPollingLabel()}`)}`,
		};
	}

	private renderTabs(innerWidth: number) {
		const promptTab = this.formatTab("1 Prompt cycle", this.state.activeView === "prompt-cycle");
		const gitTab = this.formatTab("2 Git diff", this.state.activeView === "git-diff");
		return truncateToWidth(`${promptTab} ${gitTab}`, innerWidth, "...", true);
	}

	private formatTab(label: string, active: boolean) {
		const text = ` ${label} `;
		if (active) {
			return this.theme.bg("selectedBg", this.theme.fg("text", this.theme.bold(text)));
		}
		return this.theme.fg("muted", `[${label}]`);
	}

	private getGitDiffPollingLabel() {
		return this.state.gitDiffPollingEnabled ? "live poll on" : "live poll off";
	}

	private selectFile(index: number, fileViewport: number) {
		const files = this.getActiveFiles();
		if (files.length === 0) {
			this.selectedFileIndex = 0;
			this.fileScroll = 0;
			this.viewerScroll = 0;
			return;
		}
		const next = clamp(0, index, files.length - 1);
		if (next !== this.selectedFileIndex) {
			this.selectedFileIndex = next;
			this.viewerScroll = 0;
		}
		if (this.selectedFileIndex < this.fileScroll) this.fileScroll = this.selectedFileIndex;
		if (this.selectedFileIndex >= this.fileScroll + fileViewport) this.fileScroll = this.selectedFileIndex - fileViewport + 1;
	}

	private syncSelection() {
		const files = this.getActiveFiles();
		if (files.length === 0) {
			this.selectedFileIndex = 0;
			this.fileScroll = 0;
			this.viewerScroll = 0;
			return;
		}
		this.selectedFileIndex = clamp(0, this.selectedFileIndex, files.length - 1);
		this.fileScroll = clamp(0, this.fileScroll, Math.max(0, files.length - 1));
	}

	private buildFilePane(width: number, bodyHeight: number) {
		const files = this.getActiveFiles();
		const lines: string[] = [];
		const headerColor = this.activePane === "files" ? "accent" : "muted";
		const title = this.state.activeView === "git-diff" ? "Files (git diff)" : `Files (${files.length})`;
		lines.push(this.theme.fg(headerColor, this.theme.bold(title)));
		if (files.length === 0) {
			lines.push(this.theme.fg("dim", this.getEmptyFilesMessage()));
			while (lines.length < bodyHeight) lines.push("");
			return lines;
		}

		const listRows = Math.max(1, bodyHeight - 2);
		this.fileScroll = clamp(0, this.fileScroll, Math.max(0, files.length - listRows));
		const visible = files.slice(this.fileScroll, this.fileScroll + listRows);

		for (let i = 0; i < visible.length; i++) {
			const fileIndex = this.fileScroll + i;
			const file = visible[i]!;
			const selected = fileIndex === this.selectedFileIndex;
			const prefix = selected ? this.theme.fg("accent", "▶ ") : "  ";
			const labelColor = selected ? "accent" : "text";
			const path = this.theme.fg(labelColor, file.path);
			const stats = `${this.theme.fg("toolDiffAdded", `+${file.additions}`)} ${this.theme.fg("toolDiffRemoved", `-${file.removals}`)}`;
			lines.push(`${prefix}${path} ${this.theme.fg("dim", stats)}`);
		}

		const remaining = bodyHeight - lines.length;
		if (remaining > 0) {
			const scrollInfo =
				files.length > listRows
					? `${this.fileScroll + 1}-${Math.min(files.length, this.fileScroll + listRows)}/${files.length}`
					: `${files.length} file${files.length === 1 ? "" : "s"}`;
			lines.push(this.theme.fg("dim", `Scroll ${scrollInfo}`));
		}
		while (lines.length < bodyHeight) lines.push("");
		return lines.slice(0, bodyHeight);
	}

	private buildViewerPane(width: number, bodyHeight: number) {
		const files = this.getActiveFiles();
		const selected = files[this.selectedFileIndex];
		const lines: string[] = [];
		const headerColor = this.activePane === "viewer" ? "accent" : "muted";
		lines.push(this.theme.fg(headerColor, this.theme.bold("Inline view")));

		if (!selected) {
			lines.push(this.theme.fg("dim", this.getEmptyViewerMessage()));
			while (lines.length < bodyHeight) lines.push("");
			return lines;
		}

		const kind =
			selected.kind === "created"
				? this.theme.fg("success", "created")
				: selected.kind === "deleted"
					? this.theme.fg("error", "deleted")
					: this.theme.fg("text", "modified");
		const sourceLabel = this.state.activeView === "git-diff" ? "git delta" : "workspace delta";
		const summary = `${kind}${this.theme.fg("dim", ` in ${sourceLabel}`)} ${this.theme.fg("toolDiffAdded", `+${selected.additions}`)} ${this.theme.fg("toolDiffRemoved", `-${selected.removals}`)}`;
		lines[0] = `${this.theme.fg(headerColor, this.theme.bold("Inline view"))} ${this.theme.fg("dim", "•")} ${this.theme.fg("text", selected.path)}`;
		lines.push(summary + (selected.approximate ? this.theme.fg("warning", " [approximate diff]") : ""));

		const renderedDiffLines = renderViewerDiff(selected.inlineLines);
		const viewport = Math.max(1, bodyHeight - 2);
		const maxScroll = Math.max(0, renderedDiffLines.length - viewport);
		this.viewerScroll = clamp(0, this.viewerScroll, maxScroll);
		const visible = renderedDiffLines.slice(this.viewerScroll, this.viewerScroll + viewport);

		for (const line of visible) {
			lines.push(line);
		}
		while (lines.length < bodyHeight - 1) lines.push("");
		const scrollInfo =
			renderedDiffLines.length > viewport
				? `${this.viewerScroll + 1}-${Math.min(renderedDiffLines.length, this.viewerScroll + viewport)}/${renderedDiffLines.length}`
				: `${renderedDiffLines.length} line${renderedDiffLines.length === 1 ? "" : "s"}`;
		lines.push(this.theme.fg("dim", `Scroll ${scrollInfo}`));
		return lines.slice(0, bodyHeight);
	}

	private getEmptyFilesMessage() {
		if (this.state.activeView === "prompt-cycle") {
			return this.state.lastCycle ? "No changed files." : "Run a prompt that changes files.";
		}
		const gitDiff = this.state.gitDiff;
		if (gitDiff.status === "idle" || gitDiff.status === "loading") return "Refreshing git diff…";
		if (gitDiff.status === "not_repo") return "Git diff is unavailable here.";
		if (gitDiff.status === "error") return "Git diff failed to load.";
		return gitDiff.message ?? "Working tree matches HEAD.";
	}

	private getEmptyViewerMessage() {
		if (this.state.activeView === "prompt-cycle") {
			return this.state.lastCycle ? "Select a changed file to inspect it." : "Switch to Git diff or run a prompt that changes files.";
		}
		const gitDiff = this.state.gitDiff;
		if (gitDiff.status === "idle" || gitDiff.status === "loading") return "Refreshing git diff…";
		if (gitDiff.status === "not_repo") return gitDiff.message ?? "Git diff is unavailable here.";
		if (gitDiff.status === "error") return gitDiff.message ?? "Git diff failed to load.";
		return gitDiff.message ?? "Working tree matches HEAD.";
	}
}

function clamp(min: number, value: number, max: number) {
	return Math.max(min, Math.min(max, value));
}

function padToWidth(text: string, width: number) {
	const visible = visibleWidth(text);
	return text + " ".repeat(Math.max(0, width - visible));
}
